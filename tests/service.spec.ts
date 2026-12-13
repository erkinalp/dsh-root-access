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
 * Service-level contract: registration, one-time broker activation, lazy
 * filesystem access, the relay command path, and teardown. The backend is the
 * generic `command` route running the broker unprivileged, so these tests prove
 * the lifecycle without needing a polkit prompt; the production uid-0 check is
 * asserted separately.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import RootAccessService from '../src/index.ts'

/** The production service with the uid-0 gate relaxed for unprivileged CI. */
class UnprivilegedRootAccess extends RootAccessService {
  protected override verifyPrivilege(): void {
    // Mechanics only: the broker runs as the test user through `env`.
  }
}

const disposals: Array<() => Promise<void>> = []
const dirs: string[] = []

afterEach(async () => {
  while (disposals.length > 0) await disposals.pop()?.()
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

async function sessionFor(ctx: Context, dir: string): Promise<Session> {
  const id = brandString<SessionId>(`root-${Math.random().toString(36).slice(2)}`)
  const { agent } = await ctx.agents.create({ sessionId: id, meta: { cwd: dir } })
  return agent.session
}

async function mount(service: typeof RootAccessService = UnprivilegedRootAccess): Promise<Context> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(service, { backend: 'command', command: ['env'], startupTimeoutMs: 20_000 })
  disposals.push(async () => { await ctx.fiber.dispose() })
  return ctx
}

describe('RootAccessService', () => {
  it('activates once, serves files, and runs a relayed command', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-root-svc-'))
    dirs.push(dir)
    const ctx = await mount()
    const session = await sessionFor(ctx, dir)

    ctx.rootAccess.mark(session)
    const fs = ctx.rootAccess.fsFor(session)
    if (fs === undefined) throw new Error('root filesystem was not provided for a marked session')

    const target = await fs.resolve(join(dir, 'hello.txt'))
    await fs.writeText(target, 'from root\n')
    expect(await fs.readText(target)).toBe('from root\n')

    const argv = await ctx.rootAccess.relayArgv(session.id, {
      command: 'echo "$FOO"; echo relayed >&2; exit 5',
      workdir: dir,
      timeoutMs: 5_000,
      onExpiry: 'kill',
      stdoutMaxBytes: 64_000,
      sandboxPolicy: undefined,
      env: { FOO: 'relayed-env' },
    })
    expect(argv).toBeDefined()
    const result = await runRelay(argv as string[], 'stdin-not-used')
    expect(result.code).toBe(5)
    expect(result.stdout).toBe('relayed-env\n')
    expect(result.stderr).toBe('relayed\n')
  })

  it('does not elevate a session that was never marked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-root-svc-'))
    dirs.push(dir)
    const ctx = await mount()
    const session = await sessionFor(ctx, dir)
    expect(ctx.rootAccess.fsFor(session)).toBeUndefined()
    expect(await ctx.rootAccess.relayArgv(session.id, {
      command: 'true',
      workdir: dir,
      timeoutMs: 1_000,
      onExpiry: 'kill',
      stdoutMaxBytes: 1_000,
      sandboxPolicy: undefined,
    })).toBeUndefined()
  })

  it('stops serving a session after unmark', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-root-svc-'))
    dirs.push(dir)
    const ctx = await mount()
    const session = await sessionFor(ctx, dir)
    await ctx.rootAccess.activate(session)
    expect(ctx.rootAccess.fsFor(session)).toBeDefined()
    ctx.rootAccess.unmark(session)
    expect(ctx.rootAccess.fsFor(session)).toBeUndefined()
    expect(await ctx.rootAccess.relayArgv(session.id, {
      command: 'true',
      workdir: dir,
      timeoutMs: 1_000,
      onExpiry: 'kill',
      stdoutMaxBytes: 1_000,
      sandboxPolicy: undefined,
    })).toBeUndefined()
  })

  it('refuses a broker that did not acquire uid 0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-root-svc-'))
    dirs.push(dir)
    const ctx = await mount(RootAccessService)
    const session = await sessionFor(ctx, dir)
    await expect(ctx.rootAccess.activate(session)).rejects.toMatchObject({ code: 'ROOT_ACCESS_AUTH_FAILED' })
  })
})

/** Spawn one relay exactly as the executor would and collect its streams. */
async function runRelay(argv: string[], stdin: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0] as string, argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { stdout += chunk })
    child.stderr.on('data', (chunk: string) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', code => { resolve({ code, stdout, stderr }) })
    child.stdin.end(stdin)
  })
}

async function mountRaw(config: Record<string, unknown>): Promise<Context> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(UnprivilegedRootAccess, { backend: 'command', command: ['env'], startupTimeoutMs: 10_000, ...config })
  disposals.push(async () => { await ctx.fiber.dispose() })
  return ctx
}

describe('RootAccessService registration and failures', () => {
  it('tracks registration and exposes the provider by Session id', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-root-svc-'))
    dirs.push(dir)
    const ctx = await mountRaw({})
    const session = await sessionFor(ctx, dir)
    expect(ctx.rootAccess.isMarked(session.id)).toBe(false)
    expect(ctx.rootAccess.fsForSession(session.id)).toBeUndefined()
    ctx.rootAccess.mark(session)
    expect(ctx.rootAccess.isMarked(session.id)).toBe(true)
    expect(ctx.rootAccess.fsForSession(session.id)).toBeDefined()
    ctx.rootAccess.unmark(session)
    expect(ctx.rootAccess.isMarked(session.id)).toBe(false)
  })

  it('releases the broker when the Session is disposed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-root-svc-'))
    dirs.push(dir)
    const ctx = await mountRaw({})
    const session = await sessionFor(ctx, dir)
    await ctx.rootAccess.activate(session)
    expect(ctx.rootAccess.isMarked(session.id)).toBe(true)
    ctx.emit('session/disposed', session)
    expect(ctx.rootAccess.isMarked(session.id)).toBe(false)
    expect(ctx.rootAccess.fsForSession(session.id)).toBeUndefined()
  })

  it('fails activation with the broker diagnostic when the helper cannot start', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-root-svc-'))
    dirs.push(dir)
    const ctx = await mountRaw({ helperEntry: '/nonexistent/dsh-root-helper.js' })
    const session = await sessionFor(ctx, dir)
    await expect(ctx.rootAccess.activate(session)).rejects.toMatchObject({ code: 'ROOT_ACCESS_AUTH_FAILED' })
  })

  it('refuses a call for a Session it does not hold', async () => {
    const ctx = await mountRaw({})
    await expect(ctx.rootAccess.call('missing-session', 'fs.stat', {})).rejects.toMatchObject({ code: 'ROOT_ACCESS_NOT_ARMED' })
  })
})

describe('RootAccessService defaults', () => {
  it('mounts with production defaults and starts its relay socket', async () => {
    const ctx = new Context()
    disposals.push(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(RootAccessService, {})
    expect(ctx.get('rootAccess')).toBeDefined()
    expect(ctx.rootAccess.isMarked('anything')).toBe(false)
  })
})
