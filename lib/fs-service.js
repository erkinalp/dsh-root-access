/*
 * dsh-root-access — per-session root access for DeepSeek Harness.
 * Copyright (C) 2026 the dsh-root-access authors
 *
 * This file is part of dsh-root-access and is distributed under the terms of
 * the Mozilla Public License, version 2.0. See LICENSE.
 *
 * SPDX-License-Identifier: MPL-2.0
 */
import { SandboxedFileSystem } from "@deepseek-ai/dsh-fs-sandbox";
//#region lib/types/fs-service.js
/**
* Root-aware filesystem provider. It extends the sandbox-enforcing local
* backend and changes one decision: when the per-call policy names a Session
* that is registered for root access, the mutation is delegated to that
* Session's uid-0 provider instead of running as the harness user. Reads stay
* on the local path; the read tools select the root provider directly.
* @module @deepseek-ai/dsh-root-access/fs-service
*/
/** The filesystem provider the base bundle mounts in place of the plain sandbox provider. */
var RootAwareFileSystem = class extends SandboxedFileSystem {
	async writeText(target, content, expected, signal, sandboxPolicy) {
		const root = this.rootFor(sandboxPolicy);
		if (root !== void 0) return root.writeText(target, content, expected, signal);
		return super.writeText(target, content, expected, signal, sandboxPolicy);
	}
	async writeBytes(target, data, expected, signal, sandboxPolicy) {
		const root = this.rootFor(sandboxPolicy);
		if (root !== void 0) return root.writeBytes(target, data, expected, signal);
		return super.writeBytes(target, data, expected, signal, sandboxPolicy);
	}
	async editText(target, edit, expected, signal, sandboxPolicy) {
		const root = this.rootFor(sandboxPolicy);
		if (root !== void 0) return root.editText(target, edit, expected, signal);
		return super.editText(target, edit, expected, signal, sandboxPolicy);
	}
	async patchText(target, hunks, expected, signal, sandboxPolicy) {
		const root = this.rootFor(sandboxPolicy);
		if (root !== void 0) return root.patchText(target, hunks, expected, signal);
		return super.patchText(target, hunks, expected, signal, sandboxPolicy);
	}
	async deleteFile(target, expected, signal, sandboxPolicy) {
		const root = this.rootFor(sandboxPolicy);
		if (root !== void 0) return root.deleteFile(target, expected, signal);
		return super.deleteFile(target, expected, signal, sandboxPolicy);
	}
	async moveFile(source, destination, options, signal, sandboxPolicy) {
		const root = this.rootFor(sandboxPolicy);
		if (root !== void 0) return root.moveFile(source, destination, options, signal);
		return super.moveFile(source, destination, options, signal, sandboxPolicy);
	}
	/** Resolve the Session's root provider from the per-call policy. */
	rootFor(policy) {
		const sessionId = policy?.sessionId;
		return sessionId === void 0 ? void 0 : this.ctx.get("rootAccess")?.fsForSession(sessionId);
	}
};
//#endregion
export { RootAwareFileSystem, RootAwareFileSystem as default };
