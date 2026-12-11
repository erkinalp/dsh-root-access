/*
 * dsh-root-access — per-session root access for DeepSeek Harness.
 * Copyright (C) 2026 the dsh-root-access authors
 *
 * This file is part of dsh-root-access and is distributed under the terms of
 * the Mozilla Public License, version 2.0. See LICENSE.
 *
 * SPDX-License-Identifier: MPL-2.0
 */
import { SandboxBashExecutor } from "@deepseek-ai/dsh-bash-sandbox";
//#region lib/types/executor.js
/**
* Root-aware bash executor. It inherits the sandbox executor's mechanics and
* configuration verbatim, and changes one thing: when the calling Session is
* registered for root access, the command is spawned as a user-side relay that
* forwards it to the Session's uid-0 broker. Every other Session keeps the
* configured sandbox path.
* @module @deepseek-ai/dsh-root-access/executor
*/
/** The bash executor the base bundle mounts in place of the plain sandbox executor. */
var RootBashExecutor = class extends SandboxBashExecutor {
	async execute(spec) {
		const sessionId = spec.sandboxPolicy?.sessionId;
		const root = this.ctx.get("rootAccess");
		if (sessionId === void 0 || root === void 0) return super.execute(spec);
		const argv = await root.relayArgv(sessionId, spec);
		if (argv === void 0) return super.execute(spec);
		return decorate(await this.executeArgv(spec, argv), (result) => ({
			...result,
			sandbox: {
				mode: "danger-full-access",
				denied: false
			}
		}));
	}
};
/** Replace the foreground projection once, keeping the handle's identity. */
function decorate(execution, map) {
	const base = execution.result.bind(execution);
	let projected;
	execution.result = () => {
		projected ??= base().then(map);
		return projected;
	};
	return execution;
}
//#endregion
export { RootBashExecutor, RootBashExecutor as default };
