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
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Context } from "@deepseek-ai/cordis";
import { FsError } from "@deepseek-ai/dsh-fs";
import { LocalFileSystem } from "@deepseek-ai/dsh-fs-local";
//#region lib/types/helper.js
/**
* The root broker. `node lib/helper.js serve <config.json>` runs as uid 0 and
* serves this session's privileged work over two private pipes: requests
* arrive on stdin, responses and execution events leave on stdout. The broker
* reuses `LocalFileSystem` verbatim for path identity, atomic writes, version
* guards, and error codes, so root file operations behave exactly like local
* ones; `exec` runs `bash -c` in a dedicated process group so a kill reaches
* the whole tree.
* @module @deepseek-ai/dsh-root-access/helper
*/
/** Environment a root command starts from before the caller's map is layered on. */
const ROOT_ENV = {
	PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
	HOME: "/root",
	USER: "root",
	LOGNAME: "root",
	SHELL: "/bin/bash",
	TERM: "dumb",
	NO_COLOR: "1",
	PAGER: "cat",
	GIT_PAGER: "cat"
};
/** Serialize stdout frames so a fast producer cannot interleave partial lines. */
var FrameWriter = class {
	tail = Promise.resolve();
	broken = false;
	/** Queue one frame; a broken pipe drops later frames instead of throwing. */
	send(frame) {
		if (this.broken) return;
		this.tail = this.tail.then(() => new Promise((resolve) => {
			if (this.broken) {
				resolve();
				return;
			}
			if (process.stdout.write(encodeFrame(frame))) resolve();
			else process.stdout.once("drain", resolve);
		})).catch(() => {
			this.broken = true;
		});
	}
	/** Resolve once every queued frame has flushed. */
	async flush() {
		await this.tail;
	}
};
/**
* Start the broker for one launch configuration.
* @param configPath - absolute path to the JSON launch configuration.
*/
function serve(configPath) {
	const config = JSON.parse(readFileSync(configPath, "utf8"));
	const fs = new LocalFileSystem(new Context(), {
		cwd: config.cwd,
		diffBasisMaxBytes: config.diffBasisMaxBytes ?? 10 * 1024 * 1024
	});
	const writer = new FrameWriter();
	const execs = /* @__PURE__ */ new Map();
	const framer = new LineFramer();
	/** Kill every live command, then stop the broker. */
	const shutdown = () => {
		for (const running of execs.values()) killExec(running, "SIGKILL");
		execs.clear();
		writer.flush().then(() => process.exit(0));
	};
	process.on("SIGTERM", shutdown);
	process.on("SIGINT", shutdown);
	process.stdin.on("end", shutdown);
	process.stdin.on("close", shutdown);
	process.stdin.setEncoding("utf8");
	process.stdin.on("data", (chunk) => {
		let lines;
		try {
			lines = framer.push(chunk);
		} catch (error) {
			writer.send({
				id: 0,
				ok: false,
				error: {
					code: "ROOT_ACCESS_PROTOCOL",
					message: messageOf(error)
				}
			});
			process.exitCode = 1;
			process.stdin.destroy();
			return;
		}
		for (const line of lines) handleLine(line);
	});
	async function handleLine(line) {
		if (line.trim() === "") return;
		let request;
		try {
			request = JSON.parse(line);
		} catch (error) {
			writer.send({
				id: 0,
				ok: false,
				error: {
					code: "ROOT_ACCESS_PROTOCOL",
					message: messageOf(error)
				}
			});
			return;
		}
		if (request.method === "exec") {
			startExec(request.id, request.params);
			return;
		}
		if (request.method === "kill") {
			const running = execs.get(request.id);
			if (running !== void 0) killExec(running, "SIGTERM");
			writer.send({
				id: request.id,
				ok: true,
				result: null
			});
			return;
		}
		try {
			const result = await dispatchFilesystem(request.method, request.params);
			writer.send({
				id: request.id,
				ok: true,
				result
			});
		} catch (error) {
			writer.send({
				id: request.id,
				ok: false,
				error: failureOf(error)
			});
		}
	}
	/**
	* Dispatch one `fs.*` request onto the shared local provider.
	* @param method - request method name.
	* @param params - validated-by-shape parameters from the harness.
	* @returns the JSON-serializable method result.
	*/
	async function dispatchFilesystem(method, params) {
		const input = params ?? {};
		switch (method) {
			case "fs.resolve": return fs.resolve(input.path, { ...input.cwd === void 0 ? {} : { cwd: input.cwd } });
			case "fs.stat": return await fs.stat(input.target) ?? null;
			case "fs.lstat": return await fs.lstat(input.path, { ...input.cwd === void 0 ? {} : { cwd: input.cwd } }) ?? null;
			case "fs.list": return fs.listDir(input.target);
			case "fs.readText": return fs.readText(input.target);
			case "fs.readBytes": return Buffer.from(await fs.readBytes(input.target, void 0, input.maxBytes)).toString("base64");
			case "fs.readRange": return Buffer.from(await fs.readByteRange(input.target, {
				offset: input.offset,
				length: input.length
			})).toString("base64");
			case "fs.write": return fs.writeText(input.target, input.content, input.expected);
			case "fs.writeBytes": return fs.writeBytes(input.target, Buffer.from(input.data, "base64"), input.expected);
			case "fs.edit": return fs.editText(input.target, input.edit, input.expected);
			case "fs.patch": return fs.patchText(input.target, input.hunks, input.expected);
			case "fs.delete": return fs.deleteFile(input.target, input.expected);
			case "fs.move": return fs.moveFile(input.source, input.destination, input.options);
			default: throw new FsError(`root broker does not implement "${method}"`, "FS_IO_ERROR");
		}
	}
	/**
	* Start one root command and stream its output.
	* @param id - request id every event carries.
	* @param params - `{command, cwd, env, stdin}`.
	*/
	function startExec(id, params) {
		const input = params ?? {};
		const command = input.command;
		const cwd = input.cwd;
		const env = {
			...ROOT_ENV,
			...input.env ?? {}
		};
		const child = spawn("bash", [
			"--noprofile",
			"--norc",
			"-c",
			command
		], {
			cwd,
			env,
			detached: true,
			stdio: [
				"pipe",
				"pipe",
				"pipe"
			]
		});
		const running = {
			child,
			killed: false,
			killTimer: void 0
		};
		execs.set(id, running);
		child.stdout.on("data", (chunk) => {
			writer.send({
				event: "stdout",
				id,
				data: chunk.toString("base64")
			});
		});
		child.stderr.on("data", (chunk) => {
			writer.send({
				event: "stderr",
				id,
				data: chunk.toString("base64")
			});
		});
		if (typeof input.stdin === "string" && input.stdin.length > 0) child.stdin.end(input.stdin);
		else child.stdin.end();
		const settle = (code, signal) => {
			if (running.killTimer !== void 0) clearTimeout(running.killTimer);
			execs.delete(id);
			writer.send({
				event: "exit",
				id,
				code,
				signal
			});
		};
		child.on("error", (error) => {
			if (running.killTimer !== void 0) clearTimeout(running.killTimer);
			execs.delete(id);
			writer.send({
				id,
				ok: false,
				error: {
					code: "ROOT_ACCESS_PROTOCOL",
					message: error.message
				}
			});
		});
		child.on("close", (code, signal) => {
			settle(code, signal);
		});
	}
	/** Terminate one command's process group, escalating to SIGKILL after a grace period. */
	function killExec(running, signal) {
		if (running.killed) return;
		running.killed = true;
		const pid = running.child.pid;
		if (pid === void 0) return;
		signalGroup(pid, signal);
		if (signal === "SIGTERM") {
			running.killTimer = setTimeout(() => {
				signalGroup(pid, "SIGKILL");
			}, config.killGraceMs ?? 3e3);
			running.killTimer.unref();
		}
	}
	writer.send({
		event: "ready",
		pid: process.pid,
		uid: process.getuid?.() ?? 0
	});
}
/** Signal a detached command's whole process group. */
function signalGroup(pid, signal) {
	try {
		process.kill(-pid, signal);
	} catch {
		try {
			process.kill(pid, signal);
		} catch {}
	}
}
/** Project a thrown value into the wire failure shape. */
function failureOf(error) {
	if (error instanceof FsError) return {
		code: error.code,
		message: error.message
	};
	return {
		code: "FS_IO_ERROR",
		message: messageOf(error)
	};
}
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
if (process.argv[1] !== void 0 && fileURLToPath(import.meta.url) === process.argv[1]) {
	if (process.argv[2] !== "serve" || process.argv[3] === void 0) {
		process.stderr.write("root broker: usage: node helper.js serve <config.json>\n");
		process.exit(2);
	}
	try {
		serve(process.argv[3]);
	} catch (error) {
		process.stderr.write(`root broker: ${messageOf(error)}\n`);
		process.exit(1);
	}
}
//#endregion
export { serve };
