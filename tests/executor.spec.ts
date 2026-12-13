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
 * The executor's routing decision over a real subprocess/sandbox composition:
 * a root-mode Session's command runs through the relay and reports full-access
 * facts, while an ordinary Session keeps the sandbox executor's path.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import RootAccessService from '../src/index.ts'
import { RootBashExecutor } from '../src/executor.ts'

class UnprivilegedRootAccess extends RootAccessService {
  protected override verifyPrivilege(): void {}
}

const disposals: Array<() => Promise<void>> = []
const dirs: string[] = []

afterEach(async () => {
  while (disposals.length > 0) await disposals.pop()?.()
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

async function sessionFor(ctx: Context, dir: string): Promise<Session> {
  const id = brandString<SessionId>(`exec-${Math.random().toString(36).slice(2)}`)
  const { agent } = await ctx.agents.create({ sessionId: id, meta: { cwd: dir } })
  return agent.session
}

async function mount(): Promise<Context> {
  const ctx = new Context()
  disposals.push(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(LocalSubprocess)
  await ctx.plugin(LocalSandbox)
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write' })
  await ctx.plugin(UnprivilegedRootAccess, { backend: 'command', command: ['env'], startupTimeoutMs: 20_000 })
  await ctx.plugin(RootBashExecutor, { timeoutMs: 10_000 })
  return ctx
}

describe('RootBashExecutor', () => {
  it('routes a marked Session through the relay and reports full access', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-root-exec-'))
    dirs.push(dir)
    const ctx = await mount()
    const session = await sessionFor(ctx, dir)
    await ctx.rootAccess.activate(session)

    const spec = ctx.shell.resolve({
      command: 'printf "relayed\\n"',
      workdir: dir,
      sandboxPolicy: ctx.sandboxPolicy.resolve({ session }),
    })
    const result = await (await ctx.shell.execute(spec)).result()
    expect(result.stdout.text).toBe('relayed\n')
    expect(result.sandbox).toEqual({ mode: 'danger-full-access', denied: false })
  })

  it('leaves an ordinary Session on the sandbox path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-root-exec-'))
    dirs.push(dir)
    const ctx = await mount()
    const session = await sessionFor(ctx, dir)
    const spec = ctx.shell.resolve({
      command: 'printf "plain\\n"',
      workdir: dir,
      sandboxPolicy: ctx.sandboxPolicy.resolve({ session }),
    })
    const result = await (await ctx.shell.execute(spec)).result()
    expect(result.stdout.text).toBe('plain\n')
    expect(result.sandbox?.mode).toBe('workspace-write')
  })
})

describe('RootBashExecutor without the root service', () => {
  it('keeps the sandbox path when no rootAccess service is mounted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-root-exec-'))
    dirs.push(dir)
    const ctx = new Context()
    disposals.push(async () => { await ctx.fiber.dispose() })
    await mountAgentLoopTestDependencies(ctx)
    await mountAgentLoopTestHarness(ctx)
    await ctx.plugin(LocalSubprocess)
    await ctx.plugin(LocalSandbox)
    await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write' })
    await ctx.plugin(RootBashExecutor, { timeoutMs: 10_000 })
    const session = await sessionFor(ctx, dir)
    const spec = ctx.shell.resolve({
      command: 'printf "plain\\n"',
      workdir: dir,
      sandboxPolicy: ctx.sandboxPolicy.resolve({ session }),
    })
    const result = await (await ctx.shell.execute(spec)).result()
    expect(result.stdout.text).toBe('plain\n')
  })
})
