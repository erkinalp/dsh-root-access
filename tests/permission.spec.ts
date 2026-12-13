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
 * The self-contained preset service on a stock host: the `elevation` marker
 * survives configuration, a switch authenticates before the knobs settle, and
 * switching away releases the broker.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import { RootAccessPermissionService } from '../src/permission.ts'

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

interface FakeRoot {
  calls: string[]
  mark(): void
  unmark(): void
  activate(): Promise<void>
}

function fakeRoot(): FakeRoot {
  const calls: string[] = []
  return {
    calls,
    mark: () => { calls.push('mark') },
    unmark: () => { calls.push('unmark') },
    activate: async () => { calls.push('activate') },
  }
}

async function mount(root: FakeRoot): Promise<Context> {
  const ctx = new Context()
  disposals.push(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  ctx.provide('shell', {
    sandboxMode: 'workspace-write',
    resolve() { throw new Error('preset tests do not execute bash') },
    run() { throw new Error('preset tests do not execute bash') },
    start() { throw new Error('preset tests do not execute bash') },
  })
  ctx.provide('approval', { config: { policy: 'ask' } })
  ctx.provide('rootAccess', root as never)
  await ctx.plugin(RootAccessPermissionService, { presets })
  return ctx
}

async function sessionFor(ctx: Context): Promise<Session> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-root-preset-'))
  dirs.push(dir)
  const id = brandString<SessionId>(`preset-${Math.random().toString(36).slice(2)}`)
  const { agent } = await ctx.agents.create({ sessionId: id, meta: { cwd: dir } })
  return agent.session
}

describe('RootAccessPermissionService', () => {
  it('keeps the elevation marker in the live table', async () => {
    const ctx = await mount(fakeRoot())
    const spec = ctx.permissionPresets.resolve('root-access') as { elevation?: string }
    expect(spec.elevation).toBe('root')
  })

  it('authenticates before applying a programmatic root switch', async () => {
    const root = fakeRoot()
    const ctx = await mount(root)
    const session = await sessionFor(ctx)
    await ctx.permissionPresets.set(session, 'root-access')
    expect(root.calls).toEqual(['mark', 'activate'])
    expect(ctx.permissionPresets.current(session)).toBe('root-access')
  })

  it('releases the broker when switching away', async () => {
    const root = fakeRoot()
    const ctx = await mount(root)
    const session = await sessionFor(ctx)
    await ctx.permissionPresets.set(session, 'root-access')
    await ctx.permissionPresets.set(session, 'workspace-write')
    expect(root.calls).toEqual(['mark', 'activate', 'unmark'])
    expect(ctx.permissionPresets.current(session)).toBe('workspace-write')
  })

  it('starts authentication from the Remote switch path', async () => {
    const root = fakeRoot()
    const ctx = await mount(root)
    const session = await sessionFor(ctx)
    ctx.permissionPresets.setPreset({ sessionId: session.id, preset: 'root-access' })
    await Promise.resolve()
    expect(root.calls).toContain('mark')
    expect(root.calls).toContain('activate')
    expect(ctx.permissionPresets.current(session)).toBe('root-access')
  })
})
