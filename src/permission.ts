/*
 * dsh-root-access — per-session root access for DeepSeek Harness.
 * Copyright (C) 2026 the dsh-root-access authors
 *
 * This file is part of dsh-root-access.
 *
 * dsh-root-access is free software: you can redistribute it and/or modify
 * it under the terms of the Mozilla Public License, version 2.0, as
 * published by the Mozilla Foundation.
 *
 * dsh-root-access is distributed in the hope that it will be useful, but
 * WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the Mozilla
 * Public License, version 2.0, for more details.
 *
 * You should have received a copy of the Mozilla Public License, version 2.0,
 * along with dsh-root-access. If not, see <https://mozilla.org/MPL/2.0/>.
 *
 * SPDX-License-Identifier: MPL-2.0
 */

/**
 * Self-contained permission preset service. The stock DSH preset table has no
 * concept of privilege, so this subclass accepts an `elevation: root` entry,
 * authenticates the Session before its switch settles, and marks restored
 * Sessions. It replaces the base `permission` row, so a stock 0.2/0.3 host
 * needs no core patch.
 * @module dsh-root-access/permission
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import PermissionPresetService from '@deepseek-ai/dsh-permission-presets'
import type {
  Config as BaseConfig,
  PermissionPresetSetRequest,
  PermissionSelection,
  PresetSpec,
} from '@deepseek-ai/dsh-permission-presets'
import { APPROVAL_POLICIES } from '@deepseek-ai/dsh-user-approval'
import type { ApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { SANDBOX_MODES } from '@deepseek-ai/dsh-sandbox-policy'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import type { Session } from '@deepseek-ai/dsh-session'
// Type-only: declaration-merges the optional `ctx.rootAccess` service.
import type {} from './index.ts'

/** One preset whose selection may require root elevation. */
export interface ElevationPresetSpec extends PresetSpec {
  /** Privilege the preset requires before its knobs are written. */
  elevation?: 'root'
}

/** Plugin config: the base table plus the optional elevation marker. */
export interface Config extends BaseConfig {
  /** The preset table; entries may carry `elevation: root`. */
  presets: Record<string, ElevationPresetSpec>
}

/** The permission service the bundle mounts in place of the stock one. */
export class RootAccessPermissionService extends PermissionPresetService {
  // Inline schema call: the config catalog walks `static Config` statically.
  static override Config = z.object({
    presets: z.dict(z.object({
      sandbox: z.union(SANDBOX_MODES as SandboxMode[]).required(),
      approval: z.union(APPROVAL_POLICIES as ApprovalPolicy[]).required(),
      name: z.string(),
      description: z.string(),
      elevation: z.union(['root'] as const),
    })).default({
      'read-only': { sandbox: 'read-only', approval: 'ask', name: 'read-only', description: 'Read-only file access with approval prompts.' },
      'workspace-write': {
        sandbox: 'workspace-write', approval: 'ask',
        name: 'workspace-write', description: 'Write inside the workspace and permitted temporary directories; wider retries require approval.',
      },
      'danger-full-access': { sandbox: 'danger-full-access', approval: 'never', name: 'danger-full-access', description: 'Full file access without approval prompts.' },
      'root-access': {
        sandbox: 'danger-full-access', approval: 'never', name: 'root-access',
        description: 'Authenticate through run0 once, then run this session’s shell and file operations as root.',
        elevation: 'root',
      },
    }),
    defaultPreset: z.string().volatile(),
  })

  /**
   * @param ctx - composition context carrying shell, approval, sessions, and projections.
   * @param config - the preset table, with optional elevation markers.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, config)
  }

  /**
   * Switch a Session programmatically, authenticating first when the target
   * preset requires it. A failed authentication leaves the previous preset.
   * @param session - the Session the switch belongs to.
   * @param name - the preset to switch to.
   */
  override async set(session: Session, name: string): Promise<void> {
    const spec = this.resolve(name) as ElevationPresetSpec
    const root = this.ctx.get('rootAccess')
    if (spec.elevation === 'root') {
      if (root === undefined) throw new Error('root-access: the "root-access" preset requires the rootAccess service')
      root.mark(session)
      try {
        await root.activate(session)
      } catch (error: unknown) {
        root.unmark(session)
        throw error
      }
    } else {
      root?.unmark(session)
    }
    super.set(session, name)
  }

  /**
   * Switch one live Session through the Remote path. The switch records the
   * preset immediately and starts authentication; a failure is retried and
   * reported by the first command that needs root.
   * @param request - live target Session and the preset name to switch to.
   * @returns the Session's current selection after the switch.
   */
  override setPreset(request: PermissionPresetSetRequest): PermissionSelection {
    const session = this.ctx.sessions.get(request.sessionId)
    if (session !== undefined) {
      const spec = this.resolve(request.preset) as ElevationPresetSpec
      const root = this.ctx.get('rootAccess')
      if (spec.elevation === 'root') {
        if (root === undefined) throw new Error('root-access: the "root-access" preset requires the rootAccess service')
        root.mark(session)
        void root.activate(session).catch(() => { root.unmark(session) })
      } else {
        root?.unmark(session)
      }
    }
    return super.setPreset(request)
  }

  protected override async [Service.init](): Promise<void> {
    await super[Service.init]()
    // A restored Session carries its preset in the log; mark it so the first
    // root operation authenticates lazily.
    this.ctx.on('agent/created', ({ agent }) => {
      if (this.current(agent.session) === 'root-access') this.ctx.get('rootAccess')?.mark(agent.session)
    })
  }
}

export default RootAccessPermissionService
