/*
 * dsh-root-access — per-session root access for DeepSeek Harness.
 * Copyright (C) 2026 the dsh-root-access authors
 *
 * This file is part of dsh-root-access and is distributed under the terms of
 * the Mozilla Public License, version 2.0. See LICENSE.
 *
 * SPDX-License-Identifier: MPL-2.0
 */
import { n as encodeFrame, t as LineFramer } from "./protocol-dPj_OfZu.js";
import { spawn } from "node:child_process";
import { accessSync, constants, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Service } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { HarnessError } from "@deepseek-ai/dsh-llm";
import { FS_ERROR_CODES, FsError } from "@deepseek-ai/dsh-fs";
//#region lib/types/errors.js
/**
* Structured failures for root acquisition and the broker channel. Codes are
* stable so a tool result can distinguish "this host cannot elevate" from
* "authentication was refused" from "the broker violated the protocol".
* @module @deepseek-ai/dsh-root-access/errors
*/
/** Every root-access failure code. */
const ROOT_ACCESS_ERROR_CODES = [
	"ROOT_ACCESS_UNAVAILABLE",
	"ROOT_ACCESS_AUTH_FAILED",
	"ROOT_ACCESS_PROTOCOL",
	"ROOT_ACCESS_TIMEOUT",
	"ROOT_ACCESS_NOT_ARMED"
];
/** A typed root-access failure carrying its stable code through `tool/result`. */
var RootAccessError = class extends HarnessError {
	code;
	/**
	* @param message - what failed and the concrete next step.
	* @param code - the failure class consumers route on.
	* @param options - the backend or protocol failure as `cause`.
	*/
	constructor(message, code, options) {
		super(message, code, options);
		this.name = "RootAccessError";
		this.code = code;
	}
};
/**
* A broker operation that failed on the root side. The wire carries either a
* `dsh-fs` error code (`FS_*`) or a root-access code; consumers rethrow the
* filesystem ones as {@link FsError} so existing tool error handling applies.
*/
var BrokerOperationError = class extends RootAccessError {
	remoteCode;
	/**
	* @param message - broker-side diagnostic.
	* @param remoteCode - the exact code the broker reported.
	*/
	constructor(message, remoteCode) {
		super(message, remoteCode.startsWith("ROOT_ACCESS_") ? remoteCode : "ROOT_ACCESS_PROTOCOL");
		this.remoteCode = remoteCode;
		this.name = "BrokerOperationError";
	}
};
//#endregion
//#region lib/types/backend.js
/**
* Elevation backends. One backend argv starts the root broker: `run0` (the
* systemd-native default), `pkexec`, `systemd-nspawn` for a container root
* world, or a deployment-supplied prefix such as `sudo -n` or a site wrapper.
* `auto` prefers the first executable the host actually carries, so a session
* is never offered an elevation route that cannot start.
* @module @deepseek-ai/dsh-root-access/backend
*/
/**
* Locate an executable on the current PATH without spawning it.
* @param name - bare executable name.
* @param pathValue - PATH value; defaults to `process.env.PATH`.
* @returns the absolute executable path, or undefined when absent.
*/
function findExecutable(name, pathValue = process.env.PATH ?? "") {
	for (const directory of pathValue.split(delimiter)) {
		if (directory === "") continue;
		const candidate = join(directory, name);
		try {
			accessSync(candidate, constants.X_OK);
			return candidate;
		} catch {}
	}
}
/**
* Resolve the one backend the session will use.
* @param input - route selection plus the exact broker paths.
* @returns the elevation argv and the route name.
* @throws {RootAccessError} `ROOT_ACCESS_UNAVAILABLE` when the selected or
*   probed executable does not exist, or the selected route is unconfigured.
*/
function resolveLaunch(input) {
	const suffix = [
		input.node,
		...input.nodeArgs,
		input.helper,
		"serve",
		input.configPath
	];
	switch (input.kind) {
		case "command": {
			if (input.command.length === 0) throw new RootAccessError("root-access: backend \"command\" requires a non-empty elevated command prefix (for example [\"sudo\", \"-n\"])", "ROOT_ACCESS_UNAVAILABLE");
			const [program, ...rest] = input.command;
			return {
				backend: basename(program),
				argv: [
					program,
					...rest,
					...suffix
				]
			};
		}
		case "run0": return {
			backend: "run0",
			argv: [
				requireExecutable("run0"),
				"--pipe",
				`--unit=dsh-root-${input.unitName}`,
				...suffix
			]
		};
		case "pkexec": return {
			backend: "pkexec",
			argv: [requireExecutable("pkexec"), ...suffix]
		};
		case "nspawn":
			if (input.nspawnDirectory === "") throw new RootAccessError("root-access: backend \"nspawn\" requires a root filesystem directory (nspawnDirectory)", "ROOT_ACCESS_UNAVAILABLE");
			return {
				backend: "nspawn",
				argv: [
					requireExecutable("systemd-nspawn"),
					"--quiet",
					"--pipe",
					"--directory",
					input.nspawnDirectory,
					...input.nspawnArgs,
					...suffix
				]
			};
		case "auto": {
			const run0 = findExecutable("run0");
			if (run0 !== void 0) return {
				backend: "run0",
				argv: [
					run0,
					"--pipe",
					`--unit=dsh-root-${input.unitName}`,
					...suffix
				]
			};
			const pkexec = findExecutable("pkexec");
			if (pkexec !== void 0) return {
				backend: "pkexec",
				argv: [pkexec, ...suffix]
			};
			const nspawn = findExecutable("systemd-nspawn");
			if (nspawn !== void 0 && input.nspawnDirectory !== "") return {
				backend: "nspawn",
				argv: [
					nspawn,
					"--quiet",
					"--pipe",
					"--directory",
					input.nspawnDirectory,
					...input.nspawnArgs,
					...suffix
				]
			};
			throw new RootAccessError(`root-access: no elevation route is available. Install systemd-run0 (systemd >= 254), pkexec (polkit), or configure nspawnDirectory for systemd-nspawn. Searched PATH: ${process.env.PATH ?? ""}`, "ROOT_ACCESS_UNAVAILABLE");
		}
		/* v8 ignore next 2 -- RootBackendKind is a closed union; this is the exhaustiveness guard. */
		default: throw new RootAccessError(`root-access: unknown backend ${JSON.stringify(input.kind)}`, "ROOT_ACCESS_UNAVAILABLE");
	}
}
function requireExecutable(name) {
	const found = findExecutable(name);
	if (found === void 0) throw new RootAccessError(`root-access: backend requires "${name}" on PATH; searched ${process.env.PATH ?? ""}`, "ROOT_ACCESS_UNAVAILABLE");
	return found;
}
function basename(path) {
	const separator = path.lastIndexOf("/");
	return separator === -1 ? path : path.slice(separator + 1);
}
//#endregion
//#region lib/types/broker.js
/**
* One broker connection. All methods are safe to call concurrently; ids keep
* overlapping filesystem calls and execs separate.
*/
var BrokerConnection = class {
	child;
	/** Resolves once the broker reports its pid and effective uid. */
	ready;
	framer = new LineFramer();
	pending = /* @__PURE__ */ new Map();
	execs = /* @__PURE__ */ new Map();
	nextId = 1;
	stderrTail = "";
	closed = false;
	writeTail = Promise.resolve();
	resolveReady;
	rejectReady;
	/**
	* @param child - the spawned broker process with all three pipes present.
	*/
	constructor(child) {
		this.child = child;
		this.ready = new Promise((resolve, reject) => {
			this.resolveReady = resolve;
			this.rejectReady = reject;
		});
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			this.consume(chunk);
		});
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk) => {
			this.stderrTail = (this.stderrTail + chunk).slice(-8192);
		});
		child.on("error", (error) => {
			this.die(error);
		});
		child.on("exit", (code, signal) => {
			this.die(new RootAccessError(`root-access: broker exited (${signal ?? `code ${code ?? "unknown"}`})${this.stderrTail.trim() === "" ? "" : `: ${this.stderrTail.trim()}`}`, "ROOT_ACCESS_AUTH_FAILED"));
		});
	}
	/** The broker's most recent stderr, for authentication diagnostics. */
	get diagnostics() {
		return this.stderrTail;
	}
	/**
	* Send one non-exec request and await its result.
	* @param method - `fs.*` method name.
	* @param params - JSON-serializable parameters.
	* @param signal - cancels the local wait; the broker-side operation is unaffected.
	* @returns the broker's result.
	*/
	request(method, params, signal) {
		return new Promise((resolve, reject) => {
			if (this.closed) {
				reject(new RootAccessError("root-access: broker is closed", "ROOT_ACCESS_PROTOCOL"));
				return;
			}
			const id = this.nextId++;
			const onAbort = () => {
				this.pending.delete(id);
				reject(new RootAccessError(`root-access: ${method} aborted`, "ROOT_ACCESS_PROTOCOL"));
			};
			signal?.addEventListener("abort", onAbort, { once: true });
			this.pending.set(id, {
				resolve: (value) => {
					signal?.removeEventListener("abort", onAbort);
					resolve(value);
				},
				reject: (error) => {
					signal?.removeEventListener("abort", onAbort);
					reject(error);
				},
				detach: () => {
					signal?.removeEventListener("abort", onAbort);
				}
			});
			this.write({
				id,
				method,
				params
			});
		});
	}
	/**
	* Start one elevated command.
	* @param params - `{command, cwd, env, stdin}`.
	* @param sink - receives decoded stdout and stderr.
	* @returns the handle used to kill or await the command.
	*/
	exec(params, sink) {
		const id = this.nextId++;
		const done = new Promise((resolve) => {
			this.execs.set(id, {
				sink,
				resolve
			});
		});
		this.write({
			id,
			method: "exec",
			params
		});
		return {
			id,
			done,
			kill: () => {
				this.write({
					id,
					method: "kill"
				});
			}
		};
	}
	/** Kill the broker and fail every waiter. */
	close() {
		if (this.closed) return;
		this.die(new RootAccessError("root-access: broker was shut down", "ROOT_ACCESS_PROTOCOL"));
		try {
			this.child.kill("SIGTERM");
		} catch {}
	}
	/** Queue one request frame in order. */
	write(frame) {
		this.writeTail = this.writeTail.then(() => new Promise((resolve) => {
			if (this.closed || this.child.stdin.destroyed) {
				resolve();
				return;
			}
			if (this.child.stdin.write(encodeFrame(frame))) resolve();
			else this.child.stdin.once("drain", resolve);
		})).catch(() => {});
	}
	/** Decode and route one stdout chunk. */
	consume(chunk) {
		let lines;
		try {
			lines = this.framer.push(chunk);
		} catch (error) {
			this.die(new RootAccessError(`root-access: ${error instanceof Error ? error.message : String(error)}`, "ROOT_ACCESS_PROTOCOL"));
			return;
		}
		for (const line of lines) {
			if (line.trim() === "") continue;
			let frame;
			try {
				frame = JSON.parse(line);
			} catch (error) {
				this.die(new RootAccessError(`root-access: malformed broker frame: ${String(error)}`, "ROOT_ACCESS_PROTOCOL"));
				return;
			}
			this.route(frame);
		}
	}
	/** Dispatch one decoded frame. */
	route(frame) {
		if ("event" in frame) {
			if (frame.event === "ready") {
				this.resolveReady({
					pid: frame.pid,
					uid: frame.uid
				});
				return;
			}
			if (frame.event === "exit") {
				const exec = this.execs.get(frame.id);
				if (exec !== void 0) {
					this.execs.delete(frame.id);
					exec.resolve({
						code: frame.code,
						signal: frame.signal
					});
				}
				return;
			}
			const exec = this.execs.get(frame.id);
			if (exec === void 0) return;
			if (frame.event === "stdout") exec.sink.stdout(Buffer.from(frame.data, "base64"));
			else exec.sink.stderr(Buffer.from(frame.data, "base64"));
			return;
		}
		const pending = this.pending.get(frame.id);
		if (pending === void 0) return;
		this.pending.delete(frame.id);
		if (frame.ok) pending.resolve(frame.result);
		else pending.reject(failureToError(frame.error));
	}
	/** Fail every waiter exactly once. */
	die(error) {
		if (this.closed) return;
		this.closed = true;
		this.rejectReady(error);
		for (const pending of this.pending.values()) {
			pending.detach();
			pending.reject(error);
		}
		this.pending.clear();
		for (const exec of this.execs.values()) exec.resolve({
			code: null,
			signal: null
		});
		this.execs.clear();
	}
};
/** Project a wire failure onto a typed error, preserving the remote code. */
function failureToError(failure) {
	return new BrokerOperationError(failure.message, failure.code ?? "ROOT_ACCESS_PROTOCOL");
}
//#endregion
//#region lib/types/fs.js
/**
* Session-scoped filesystem provider over the root broker. It mirrors the
* `dsh-fs` Service Definition method for method; the broker runs
* `LocalFileSystem` as uid 0, so target identity (realpath), atomic writes,
* version guards, line-ending preservation, and error codes are the same as the
* local provider's.
* @module @deepseek-ai/dsh-root-access/fs
*/
const fsCodes = new Set(FS_ERROR_CODES);
/**
* A session's root filesystem. Construct one per session; the same session
* always sees the same realpath identities because every call lands on the same
* broker process.
*/
var RootFileSystem = class {
	call;
	defaultCwd;
	/**
	* @param call - sends one request to the session's broker.
	* @param defaultCwd - resolution base for relative paths when a caller omits one.
	*/
	constructor(call, defaultCwd) {
		this.call = call;
		this.defaultCwd = defaultCwd;
	}
	/** Root access is unconfined by definition; the executor reports the same fact. */
	get sandboxMode() {
		return "danger-full-access";
	}
	/** {@inheritDoc FileSystem.resolve} */
	async resolve(path, opts) {
		return this.invoke("fs.resolve", {
			path,
			cwd: opts?.cwd ?? this.defaultCwd
		}, opts?.signal);
	}
	/** {@inheritDoc FileSystem.processPath} */
	processPath(target) {
		return String(target.targetKey);
	}
	/** Host paths and root paths are the same namespace on this backend. */
	processPathFromHostPath(hostPath) {
		return hostPath;
	}
	/** {@inheritDoc FileSystem.fileUrl} */
	fileUrl(target) {
		return pathToFileURL(this.processPath(target)).href;
	}
	/** {@inheritDoc FileSystem.contains} */
	contains(parent, child) {
		const path = posix.relative(this.processPath(parent), this.processPath(child));
		return path === "" || !path.startsWith("../") && path !== ".." && !posix.isAbsolute(path);
	}
	/** {@inheritDoc FileSystem.stat} */
	async stat(target, signal) {
		return await this.invoke("fs.stat", { target }, signal) ?? void 0;
	}
	/** {@inheritDoc FileSystem.lstat} */
	async lstat(path, opts, signal) {
		return await this.invoke("fs.lstat", {
			path,
			cwd: opts?.cwd ?? this.defaultCwd
		}, signal) ?? void 0;
	}
	/** {@inheritDoc FileSystem.readText} */
	readText(target, signal) {
		return this.invoke("fs.readText", { target }, signal);
	}
	/** {@inheritDoc FileSystem.streamText} */
	async streamText(target, signal) {
		const text = await this.readText(target, signal);
		return (async function* chunks() {
			const size = 64 * 1024;
			for (let offset = 0; offset < text.length; offset += size) {
				signal?.throwIfAborted();
				yield text.slice(offset, offset + size);
			}
			if (text.length === 0) yield "";
		})();
	}
	/** {@inheritDoc FileSystem.readBytes} */
	async readBytes(target, signal, maxBytes) {
		const encoded = await this.invoke("fs.readBytes", {
			target,
			maxBytes
		}, signal);
		return Buffer.from(encoded, "base64");
	}
	/** {@inheritDoc FileSystem.readByteRange} */
	async readByteRange(target, range, signal) {
		const encoded = await this.invoke("fs.readRange", {
			target,
			...range
		}, signal);
		return Buffer.from(encoded, "base64");
	}
	/** {@inheritDoc FileSystem.listDir} */
	listDir(target, signal) {
		return this.invoke("fs.list", { target }, signal);
	}
	/** {@inheritDoc FileSystem.writeText} */
	writeText(target, content, expected, signal, _sandboxPolicy) {
		return this.invoke("fs.write", {
			target,
			content,
			expected
		}, signal);
	}
	/** {@inheritDoc FileSystem.writeBytes} */
	writeBytes(target, data, expected, signal, _sandboxPolicy) {
		return this.invoke("fs.writeBytes", {
			target,
			data: Buffer.from(data).toString("base64"),
			expected
		}, signal);
	}
	/** {@inheritDoc FileSystem.editText} */
	editText(target, edit, expected, signal, _sandboxPolicy) {
		return this.invoke("fs.edit", {
			target,
			edit,
			expected
		}, signal);
	}
	/** {@inheritDoc FileSystem.patchText} */
	patchText(target, hunks, expected, signal, _sandboxPolicy) {
		return this.invoke("fs.patch", {
			target,
			hunks,
			expected
		}, signal);
	}
	/** {@inheritDoc FileSystem.deleteFile} */
	deleteFile(target, expected, signal, _sandboxPolicy) {
		return this.invoke("fs.delete", {
			target,
			expected
		}, signal);
	}
	/** {@inheritDoc FileSystem.moveFile} */
	moveFile(source, destination, options, signal, _sandboxPolicy) {
		return this.invoke("fs.move", {
			source,
			destination,
			options
		}, signal);
	}
	/** Send one request, translating broker filesystem failures into `FsError`. */
	async invoke(method, params, signal) {
		try {
			return await this.call(method, params, signal);
		} catch (error) {
			if (error instanceof BrokerOperationError && fsCodes.has(error.remoteCode)) throw new FsError(error.message, error.remoteCode);
			throw error;
		}
	}
};
//#endregion
//#region lib/types/index.js
/**
* The root-access capability (`ctx.rootAccess`). It owns one elevated broker
* per root-mode Session: selecting a root-access permission preset authenticates
* once through `run0` (or `pkexec`, `nspawn`, or a deployment command), and every
* later shell command and file operation for that Session is served by the same
* uid-0 process until the Session is disposed or switches away.
* @module @deepseek-ai/dsh-root-access
*/
/**
* Owns root-mode Session registration, broker lifecycle, the private relay
* socket, and the model-visible privilege context. It is mounted wherever the
* `root-access` permission preset may be selected; without this service that
* preset fails loudly instead of silently running as the invoking user.
*/
var RootAccessService = class RootAccessService extends Service {
	config;
	static Config = z.object({
		backend: z.union([
			"auto",
			"run0",
			"pkexec",
			"nspawn",
			"command"
		]).default("auto"),
		command: z.array(z.string()).default([]),
		nspawnDirectory: z.string().default(""),
		nspawnArgs: z.array(z.string()).default([]),
		helperEntry: z.string().default(""),
		nodePath: z.string().default(""),
		startupTimeoutMs: z.number().default(18e4),
		killGraceMs: z.number().default(5e3)
	});
	/**
	* Startup-guard smoke compatibility. The guard probes `default.apply`, which a
	* bare class answers with `Function.prototype.apply`, then invokes the class
	* without `new`. Mounting through the context makes that probe side-effect
	* free; the real Loader constructs this class directly and never calls this.
	* @param ctx - the composition context to mount the service on.
	* @param config - the plugin configuration.
	*/
	static apply(ctx, config) {
		ctx.plugin(RootAccessService, config);
	}
	helperEntry;
	relayEntry;
	nodePath;
	nodeArgs;
	marked = /* @__PURE__ */ new Set();
	sessionsById = /* @__PURE__ */ new Map();
	brokers = /* @__PURE__ */ new Map();
	starting = /* @__PURE__ */ new Map();
	fileSystems = /* @__PURE__ */ new Map();
	launchDir;
	socketDir;
	socketPath;
	server;
	closed = false;
	constructor(ctx, config) {
		super(ctx, "rootAccess");
		this.config = config;
		const built = (name) => fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? `./${name}.ts` : `./${name}.js`, import.meta.url));
		this.helperEntry = config.helperEntry === "" ? built("helper") : config.helperEntry;
		this.relayEntry = built("relay");
		this.nodePath = config.nodePath === "" ? process.execPath : config.nodePath;
		this.nodeArgs = import.meta.url.endsWith(".ts") ? ["--import", import.meta.resolve("tsx/esm")] : [];
		this.launchDir = mkdtempSync(join(tmpdir(), "dsh-root-access-"));
		this.socketDir = mkdtempSync(join(tmpdir(), "dsh-root-relay-"));
		this.socketPath = join(this.socketDir, "relay.sock");
	}
	async [Service.init]() {
		const ctx = this.ctx;
		if (process.platform !== "win32") {
			this.server = createServer((socket) => {
				this.serveRelay(socket);
			});
			await new Promise((resolve, reject) => {
				this.server?.once("error", reject);
				this.server?.listen(this.socketPath, () => {
					resolve();
				});
			});
			this.server.unref();
		}
		ctx.on("session/disposed", (session) => {
			this.release(session.id);
		}, true);
		ctx.on("session/event", (session, event) => {
			if (event.type === "permission/preset" && event.data.preset !== "root-access") this.release(session.id);
		});
		ctx.inject(["systemPrompt"], (scope) => {
			scope.systemPrompt.context({
				name: "root-access:privilege",
				order: scope.systemPrompt.getContextOrder("SANDBOX_POLICY") + 1,
				text: (context) => {
					const session = context.agent?.session;
					if (session === void 0 || !this.isRootMode(session)) return "";
					return "Current privilege: root (uid 0). Shell commands and file operations for this session run through a run0-authenticated root broker; they are not confined by the DSH file sandbox and they may modify any host path the root account can modify. Prefer the narrowest command that completes the task.";
				}
			});
		});
		ctx.effect(() => () => {
			this.shutdown();
		}, "rootAccess.server");
	}
	/**
	* Whether the Session is in root mode, from an explicit mark or from the
	* durable preset the Session currently carries. The preset check keeps the
	* `/permission` command and restored Sessions working without this plugin's
	* own switch path.
	*/
	isRootMode(session) {
		if (this.marked.has(session.id)) return true;
		return this.ctx.get("permissionPresets")?.current(session) === "root-access";
	}
	/**
	* Register a Session as root-mode without authenticating yet. The permission
	* preset service calls this when it records or restores the preset; the first
	* command or file operation then authenticates lazily.
	* @param session - the live Session whose preset selects root access.
	*/
	mark(session) {
		if (this.closed) throw new RootAccessError("root-access: service is disposed", "ROOT_ACCESS_PROTOCOL");
		this.marked.add(session.id);
		this.sessionsById.set(session.id, session);
	}
	/**
	* Remove root-mode registration and stop the Session's broker.
	* @param session - the Session that switched to a non-root preset or is being created again.
	*/
	unmark(session) {
		this.marked.delete(session.id);
		this.sessionsById.delete(session.id);
		this.fileSystems.delete(session.id);
		this.release(session.id);
	}
	/**
	* Whether this Session is registered as root-mode.
	* @param sessionId - the branded Session id from the sandbox policy.
	* @returns true when the Session is marked for root access.
	*/
	isMarked(sessionId) {
		return this.marked.has(sessionId);
	}
	/**
	* Authenticate and start the Session's broker. Idempotent; concurrent calls
	* share one launch.
	* @param session - the Session to elevate.
	*/
	async activate(session) {
		this.mark(session);
		await this.ensure(session.id);
	}
	/**
	* The Session's root filesystem, or undefined when the Session is not in
	* root-mode. Every method authenticates lazily through {@link ensure}.
	* @param session - the calling Session.
	* @returns the provider bound to this Session's broker.
	*/
	fsFor(session) {
		if (!this.isRootMode(session)) return void 0;
		this.sessionsById.set(session.id, session);
		let fs = this.fileSystems.get(session.id);
		if (fs === void 0) {
			fs = new RootFileSystem((method, params, signal) => this.call(session.id, method, params, signal), this.workspaceRoot(session));
			this.fileSystems.set(session.id, fs);
		}
		return fs;
	}
	/**
	* The root filesystem for a Session id, for consumers that carry the id in a
	* per-call policy rather than a live Session object.
	* @param sessionId - the branded Session id from the sandbox policy.
	* @returns the provider, or undefined when the Session is not in root-mode.
	*/
	fsForSession(sessionId) {
		const session = this.sessionsById.get(sessionId) ?? this.ctx.get("sessions")?.get(sessionId);
		return session === void 0 ? void 0 : this.fsFor(session);
	}
	/**
	* Build the argv that runs one command through this Session's broker, or
	* undefined when the Session is not in root-mode.
	* @param sessionId - calling Session id from the resolved sandbox policy.
	* @param spec - the resolved shell spec whose command, cwd, env, and stdin
	*   travel to the broker.
	* @returns the relay argv for the executor, or undefined for a normal command.
	*/
	async relayArgv(sessionId, spec) {
		const session = this.sessionsById.get(sessionId) ?? this.ctx.get("sessions")?.get(sessionId);
		if (session === void 0 || !this.isRootMode(session)) return void 0;
		this.sessionsById.set(sessionId, session);
		await this.ensure(sessionId);
		const requestPath = join(this.socketDir, `exec-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
		writeFileSync(requestPath, JSON.stringify({
			sessionId,
			command: spec.command,
			cwd: spec.workdir,
			env: {
				...spec.env,
				...spec.dshEnv
			}
		}), { mode: 384 });
		return [
			this.nodePath,
			...this.nodeArgs,
			this.relayEntry,
			this.socketPath,
			requestPath
		];
	}
	/**
	* Send one filesystem request to the Session's broker.
	* @param sessionId - the branded Session whose broker serves the request.
	* @param method - `fs.*` method name.
	* @param params - JSON-serializable method parameters.
	* @param signal - cancels the local wait; the broker-side operation is unaffected.
	* @returns the broker's typed result.
	*/
	async call(sessionId, method, params, signal) {
		return (await this.ensure(sessionId)).request(method, params, signal);
	}
	/** Stop one Session's broker and forget its registration. */
	release(sessionId) {
		this.marked.delete(sessionId);
		this.sessionsById.delete(sessionId);
		this.fileSystems.delete(sessionId);
		this.brokers.get(sessionId)?.close();
		this.brokers.delete(sessionId);
	}
	/** Return the live broker, starting it when necessary. */
	async ensure(sessionId) {
		const existing = this.brokers.get(sessionId);
		if (existing !== void 0) return existing;
		let pending = this.starting.get(sessionId);
		if (pending === void 0) {
			pending = this.start(sessionId).finally(() => {
				this.starting.delete(sessionId);
			});
			this.starting.set(sessionId, pending);
		}
		return pending;
	}
	/** Spawn and authenticate one broker. */
	async start(sessionId) {
		if (this.closed) throw new RootAccessError("root-access: service is disposed", "ROOT_ACCESS_PROTOCOL");
		if (process.platform === "win32") throw new RootAccessError("root-access: this platform has no supported elevation route; root access requires Linux with systemd-run0 (systemd >= 254), pkexec, or a systemd-nspawn root filesystem.", "ROOT_ACCESS_UNAVAILABLE");
		const session = this.sessionsById.get(sessionId);
		if (session === void 0) throw new RootAccessError(`root-access: no live Session "${sessionId}" is registered for root access`, "ROOT_ACCESS_NOT_ARMED");
		const configPath = join(this.launchDir, `launch-${sessionId.replaceAll(/[^A-Za-z0-9_.-]/g, "_")}.json`);
		writeFileSync(configPath, JSON.stringify({
			cwd: this.workspaceRoot(session),
			killGraceMs: this.config.killGraceMs
		}), { mode: 384 });
		const launch = resolveLaunch({
			kind: this.config.backend,
			command: this.config.command,
			nspawnDirectory: this.config.nspawnDirectory,
			nspawnArgs: this.config.nspawnArgs,
			node: this.nodePath,
			nodeArgs: this.nodeArgs,
			helper: this.helperEntry,
			configPath,
			unitName: sessionId.slice(0, 32)
		});
		const [program, ...args] = launch.argv;
		const broker = new BrokerConnection(spawn(program, args, {
			stdio: [
				"pipe",
				"pipe",
				"pipe"
			],
			cwd: "/",
			env: process.env
		}));
		try {
			const ready = await withTimeout(broker.ready, this.config.startupTimeoutMs, () => {
				broker.close();
				return new RootAccessError(`root-access: ${launch.backend} did not start the broker within ${this.config.startupTimeoutMs} ms. Complete the authentication prompt, or start a polkit agent (for example polkit-gnome-authentication-agent-1) and retry.`, "ROOT_ACCESS_TIMEOUT");
			});
			this.verifyPrivilege(ready);
			this.brokers.set(sessionId, broker);
			return broker;
		} catch (error) {
			broker.close();
			if (error instanceof RootAccessError) throw error;
			throw new RootAccessError(`root-access: ${launch.backend} failed to start the broker: ${error instanceof Error ? error.message : String(error)}` + (broker.diagnostics.trim() === "" ? "" : `\n${broker.diagnostics.trim()}`), "ROOT_ACCESS_AUTH_FAILED", { cause: error });
		} finally {
			rmSync(configPath, { force: true });
		}
	}
	/**
	* Reject a broker that did not acquire uid 0. Subclasses may relax this for
	* a mechanics test; production compositions must keep it.
	* @param ready - the broker's self-reported pid and effective uid.
	*/
	verifyPrivilege(ready) {
		if (ready.uid === 0) return;
		throw new RootAccessError(`root-access: the broker started as uid ${ready.uid}, not 0. The selected backend did not elevate; use run0, pkexec, or a command prefix that really escalates.`, "ROOT_ACCESS_AUTH_FAILED");
	}
	/** Serve one relay connection: forward its command to the owning broker. */
	serveRelay(socket) {
		const framer = new LineFramer();
		const handles = /* @__PURE__ */ new Map();
		socket.setEncoding("utf8");
		socket.on("data", (chunk) => {
			for (const line of framer.push(chunk)) {
				if (line.trim() === "") continue;
				let frame;
				try {
					frame = JSON.parse(line);
				} catch {
					socket.destroy();
					return;
				}
				this.handleRelay(frame, socket, handles);
			}
		});
		socket.on("close", () => {
			for (const handle of handles.values()) handle.kill();
			handles.clear();
		});
		socket.on("error", () => {
			for (const handle of handles.values()) handle.kill();
			handles.clear();
		});
	}
	/** Start or stop one relay-owned command. */
	async handleRelay(frame, socket, handles) {
		if (frame.method === "kill") {
			handles.get(frame.id)?.kill();
			return;
		}
		if (frame.method !== "exec") {
			socket.write(encodeFrame({
				id: frame.id,
				ok: false,
				error: {
					code: "ROOT_ACCESS_PROTOCOL",
					message: `relay sent unknown method "${frame.method}"`
				}
			}));
			return;
		}
		let broker;
		try {
			broker = await this.ensure(frame.sessionId);
		} catch (error) {
			socket.write(encodeFrame({
				id: frame.id,
				ok: false,
				error: {
					code: "ROOT_ACCESS_NOT_ARMED",
					message: error instanceof Error ? error.message : String(error)
				}
			}));
			return;
		}
		const handle = broker.exec(frame.params, {
			stdout: (data) => {
				socket.write(encodeFrame({
					event: "stdout",
					id: frame.id,
					data: data.toString("base64")
				}));
			},
			stderr: (data) => {
				socket.write(encodeFrame({
					event: "stderr",
					id: frame.id,
					data: data.toString("base64")
				}));
			}
		});
		handles.set(frame.id, handle);
		handle.done.then(({ code, signal }) => {
			handles.delete(frame.id);
			if (!socket.destroyed) socket.write(encodeFrame({
				event: "exit",
				id: frame.id,
				code,
				signal
			}));
		});
	}
	/** The Session's workspace root, which is also the broker's default cwd. */
	workspaceRoot(session) {
		return this.ctx.get("workingDirectory")?.get(session) ?? session.header.cwd ?? process.cwd();
	}
	/** Stop every broker and remove the private directories. */
	shutdown() {
		if (this.closed) return;
		this.closed = true;
		for (const broker of this.brokers.values()) broker.close();
		this.brokers.clear();
		this.server?.close();
		this.server = void 0;
		rmSync(this.launchDir, {
			recursive: true,
			force: true
		});
		rmSync(this.socketDir, {
			recursive: true,
			force: true
		});
	}
};
/** Await one promise with a deadline; `onTimeout` produces the failure. */
function withTimeout(promise, ms, onTimeout) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			reject(onTimeout());
		}, ms);
		timer.unref();
		promise.then((value) => {
			clearTimeout(timer);
			resolve(value);
		}, (error) => {
			clearTimeout(timer);
			reject(error instanceof Error ? error : new Error(String(error)));
		});
	});
}
//#endregion
export { ROOT_ACCESS_ERROR_CODES, RootAccessError, RootAccessService, RootAccessService as default, findExecutable, resolveLaunch };
