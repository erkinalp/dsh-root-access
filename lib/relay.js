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
import { readFileSync, unlinkSync } from "node:fs";
import { connect } from "node:net";
import { fileURLToPath } from "node:url";
//#region lib/types/relay.js
/**
* User-side bridge for one elevated command. The harness spawns this relay
* inside its normal subprocess machinery, so timeouts, output capture, spill
* files, and kill escalation keep working; the relay forwards the command to
* the session's root broker over the service's private Unix socket and copies
* the broker's frames onto its own stdio.
* @module @deepseek-ai/dsh-root-access/relay
*/
/** Correlation id of the single exec this relay owns. */
const EXEC_ID = 1;
/**
* Run one relay until the command settles.
* @param socketPath - the service's private socket.
* @param requestPath - JSON request file written by the harness; unlinked after reading.
*/
function relay(socketPath, requestPath) {
	const request = JSON.parse(readFileSync(requestPath, "utf8"));
	unlinkSync(requestPath);
	const socket = connect(socketPath);
	let finished = false;
	const stdin = readFileSync(0, "utf8");
	const framer = new LineFramer();
	const write = (frame) => {
		if (!socket.destroyed) socket.write(encodeFrame(frame));
	};
	const finish = (code, signal) => {
		if (finished) return;
		finished = true;
		socket.destroy();
		if (code !== null) {
			process.exitCode = code;
			return;
		}
		if (signal !== null) process.stdout.write("", () => {
			try {
				process.kill(process.pid, signal);
			} catch {
				process.exitCode = 128;
			}
		});
	};
	const terminate = (signal) => {
		write({
			id: EXEC_ID,
			method: "kill"
		});
		setTimeout(() => {
			process.exit(143);
		}, 250).unref();
	};
	process.on("SIGTERM", () => {
		terminate("SIGTERM");
	});
	process.on("SIGINT", () => {
		terminate("SIGINT");
	});
	socket.on("connect", () => {
		write({
			id: EXEC_ID,
			method: "exec",
			sessionId: request.sessionId,
			params: {
				command: request.command,
				cwd: request.cwd,
				env: request.env,
				stdin
			}
		});
	});
	socket.on("data", (chunk) => {
		for (const line of framer.push(chunk.toString("utf8"))) {
			if (line.trim() === "") continue;
			const frame = JSON.parse(line);
			if ("event" in frame) {
				if (frame.event === "stdout") process.stdout.write(Buffer.from(frame.data, "base64"));
				else if (frame.event === "stderr") process.stderr.write(Buffer.from(frame.data, "base64"));
				else if (frame.event === "exit") finish(frame.code, frame.signal);
			} else if (frame.id === EXEC_ID && !frame.ok) {
				process.stderr.write(`${frame.error.message}\n`);
				process.exitCode = 1;
				finished = true;
				socket.destroy();
			}
		}
	});
	socket.on("error", (error) => {
		process.stderr.write(`root-access relay: ${error.message}\n`);
		process.exitCode = 1;
		finished = true;
		socket.destroy();
	});
	socket.on("close", () => {
		if (!finished) {
			process.stderr.write("root-access relay: broker connection closed before the command settled\n");
			process.exitCode = 1;
		}
	});
}
if (process.argv[1] !== void 0 && fileURLToPath(import.meta.url) === process.argv[1]) {
	const socketPath = process.argv[2];
	const requestPath = process.argv[3];
	if (socketPath === void 0 || requestPath === void 0) {
		process.stderr.write("root-access relay: usage: node relay.js <socket> <request.json>\n");
		process.exit(2);
	}
	try {
		relay(socketPath, requestPath);
	} catch (error) {
		process.stderr.write(`root-access relay: ${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(1);
	}
}
//#endregion
export { relay };
