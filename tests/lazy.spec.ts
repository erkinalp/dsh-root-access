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
 * Lazy root-mode detection: a Session whose durable preset is `root-access`
 * elevates even when the switch came from the stock `/permission` command
 * rather than this plugin's own path.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import RootAccessService from '../src/index.ts'
import { RootAccessPermissionService } from '../src/permission.ts'

class UnprivilegedRootAccess extends RootAccessService {
  protected override verifyPrivilege(): void {}
}

const presets = {
  'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
  'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
  'root-access': { sandbox: 'danger-full-access', approval: 'never', elevation: 'root' },
} as const

const dirs: string[] = []
const disposals: Array<() => Promise<void>> = []

afterEach(async () => {
  while (disposals.length > 0) await disposals.pop()?.()
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

async function mount(): Promise<{ ctx: Context; session: Session; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-root-lazy-'))
  dirs.push(dir)
  const ctx = new Context()
  disposals.push(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  ctx.provide('shell', {
    sandboxMode: 'workspace-write',
    resolve() { throw new Error('lazy tests do not execute bash') },
    run() { throw new Error('lazy tests do not execute bash') },
    start() { throw new Error('lazy tests do not execute bash') },
  })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(UnprivilegedRootAccess, { backend: 'command', command: ['env'], startupTimeoutMs: 20_000 })
  await ctx.plugin(RootAccessPermissionService, { presets })
  const id = brandString<SessionId>(`lazy-${Math.random().toString(36).slice(2)}`)
  const { agent } = await ctx.agents.create({ sessionId: id, meta: { cwd: dir } })
  return { ctx, session: agent.session, dir }
}

describe('lazy root-mode detection', () => {
  it('elevates a Session whose durable preset is root-access, without a plugin switch', async () => {
    const { ctx, session, dir } = await mount()
    session.append('sandbox/mode', { mode: 'danger-full-access' })
    session.append('approval/policy', { policy: 'never' })
    session.append('permission/preset', { preset: 'root-access' })

    expect(ctx.permissionPresets.current(session)).toBe('root-access')
    expect(ctx.rootAccess.fsFor(session)).toBeDefined()

    const argv = await ctx.rootAccess.relayArgv(session.id, {
      command: 'true',
      workdir: dir,
      timeoutMs: 5_000,
      onExpiry: 'kill',
      stdoutMaxBytes: 1_000,
      sandboxPolicy: undefined,
    })
    expect(argv).toBeDefined()
  })

  it('drops root mode when another preset is recorded', async () => {
    const { ctx, session } = await mount()
    session.append('sandbox/mode', { mode: 'danger-full-access' })
    session.append('approval/policy', { policy: 'never' })
    session.append('permission/preset', { preset: 'root-access' })
    expect(ctx.rootAccess.fsFor(session)).toBeDefined()
    session.append('permission/preset', { preset: 'workspace-write' })
    expect(ctx.rootAccess.fsFor(session)).toBeUndefined()
  })
})
