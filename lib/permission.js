/*
 * dsh-root-access — per-session root access for DeepSeek Harness.
 * Copyright (C) 2026 the dsh-root-access authors
 *
 * This file is part of dsh-root-access and is distributed under the terms of
 * the Mozilla Public License, version 2.0. See LICENSE.
 *
 * SPDX-License-Identifier: MPL-2.0
 */
import { Service } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import PermissionPresetService from "@deepseek-ai/dsh-permission-presets";
import { APPROVAL_POLICIES } from "@deepseek-ai/dsh-user-approval";
import { SANDBOX_MODES } from "@deepseek-ai/dsh-sandbox-policy";
//#region lib/types/permission.js
/**
* Self-contained permission preset service. The stock DSH preset table has no
* concept of privilege, so this subclass accepts an `elevation: root` entry,
* authenticates the Session before its switch settles, and marks restored
* Sessions. It replaces the base `permission` row, so a stock 0.2/0.3 host
* needs no core patch.
* @module dsh-root-access/permission
*/
/** The permission service the bundle mounts in place of the stock one. */
var RootAccessPermissionService = class extends PermissionPresetService {
	static Config = z.object({
		presets: z.dict(z.object({
			sandbox: z.union(SANDBOX_MODES).required(),
			approval: z.union(APPROVAL_POLICIES).required(),
			name: z.string(),
			description: z.string(),
			elevation: z.union(["root"])
		})).default({
			"read-only": {
				sandbox: "read-only",
				approval: "ask",
				name: "read-only",
				description: "Read-only file access with approval prompts."
			},
			"workspace-write": {
				sandbox: "workspace-write",
				approval: "ask",
				name: "workspace-write",
				description: "Write inside the workspace and permitted temporary directories; wider retries require approval."
			},
			"danger-full-access": {
				sandbox: "danger-full-access",
				approval: "never",
				name: "danger-full-access",
				description: "Full file access without approval prompts."
			},
			"root-access": {
				sandbox: "danger-full-access",
				approval: "never",
				name: "root-access",
				description: "Authenticate through run0 once, then run this session’s shell and file operations as root.",
				elevation: "root"
			}
		}),
		defaultPreset: z.string().volatile()
	});
	/**
	* @param ctx - composition context carrying shell, approval, sessions, and projections.
	* @param config - the preset table, with optional elevation markers.
	*/
	constructor(ctx, config) {
		super(ctx, config);
	}
	/**
	* Switch a Session programmatically, authenticating first when the target
	* preset requires it. A failed authentication leaves the previous preset.
	* @param session - the Session the switch belongs to.
	* @param name - the preset to switch to.
	*/
	async set(session, name) {
		const spec = this.resolve(name);
		const root = this.ctx.get("rootAccess");
		if (spec.elevation === "root") {
			if (root === void 0) throw new Error("root-access: the \"root-access\" preset requires the rootAccess service");
			root.mark(session);
			try {
				await root.activate(session);
			} catch (error) {
				root.unmark(session);
				throw error;
			}
		} else root?.unmark(session);
		super.set(session, name);
	}
	/**
	* Switch one live Session through the Remote path. The switch records the
	* preset immediately and starts authentication; a failure is retried and
	* reported by the first command that needs root.
	* @param request - live target Session and the preset name to switch to.
	* @returns the Session's current selection after the switch.
	*/
	setPreset(request) {
		const session = this.ctx.sessions.get(request.sessionId);
		if (session !== void 0) {
			const spec = this.resolve(request.preset);
			const root = this.ctx.get("rootAccess");
			if (spec.elevation === "root") {
				if (root === void 0) throw new Error("root-access: the \"root-access\" preset requires the rootAccess service");
				root.mark(session);
				root.activate(session).catch(() => {
					root.unmark(session);
				});
			} else root?.unmark(session);
		}
		return super.setPreset(request);
	}
	async [Service.init]() {
		await super[Service.init]();
		this.ctx.on("agent/created", ({ agent }) => {
			if (this.current(agent.session) === "root-access") this.ctx.get("rootAccess")?.mark(agent.session);
		});
	}
};
//#endregion
export { RootAccessPermissionService, RootAccessPermissionService as default };
