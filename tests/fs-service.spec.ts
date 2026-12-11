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
 * The mounted filesystem's routing decision: a mutation whose per-call policy
 * names a root-mode Session goes to that Session's provider, while every other
 * mutation keeps the sandboxed local path.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { FsVersion } from '@deepseek-ai/dsh-fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { FsTarget, FsWriteIntent, FsWriteOutcome } from '@deepseek-ai/dsh-fs'
import { RootAwareFileSystem } from '../src/fs-service.ts'

const dirs: string[] = []

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

interface Write {
  target: FsTarget
  content: string
  expected: FsWriteIntent | undefined
}

function fakeRoot(writes: Write[]): unknown {
  return {
    writeText(target: FsTarget, content: string, expected?: FsWriteIntent): Promise<FsWriteOutcome> {
      writes.push({ target, content, expected })
      return Promise.resolve({ operation: 'create', version: FsVersion('root-version'), before: null, after: content })
    },
  }
}

async function mount(writes: Write[]): Promise<Context> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-root-fs-'))
  dirs.push(dir)
  const ctx = new Context()
  ctx.provide('sandboxPolicy', {
    defaultMode: 'workspace-write',
    resolve: () => ({ mode: 'workspace-write', workspaceRoot: dir }),
  } as never)
  ctx.provide('rootAccess', {
    fsForSession: (sessionId: string) => sessionId === 'root-session' ? fakeRoot(writes) : undefined,
  } as never)
  await ctx.plugin(RootAwareFileSystem, { cwd: dir })
  return ctx
}

describe('RootAwareFileSystem', () => {
  it('delegates a mutation whose policy names a root-mode Session', async () => {
    const writes: Write[] = []
    const ctx = await mount(writes)
    const target = await ctx.fs.resolve(join(tmpdir(), 'root-owned.txt'))
    const outcome = await ctx.fs.writeText(target, 'owned by root', undefined, undefined, {
      mode: 'danger-full-access',
      workspaceRoot: tmpdir(),
      sessionId: brandString<SessionId>('root-session'),
    })
    expect(writes).toHaveLength(1)
    expect(writes[0]?.content).toBe('owned by root')
    expect(outcome.version).toBe('root-version')
  })

  it('keeps the local path for a Session that is not root-mode', async () => {
    const writes: Write[] = []
    const ctx = await mount(writes)
    const target = await ctx.fs.resolve(join(tmpdir(), 'local.txt'))
    await ctx.fs.writeText(target, 'local', undefined, undefined, {
      mode: 'danger-full-access',
      workspaceRoot: tmpdir(),
      sessionId: brandString<SessionId>('ordinary-session'),
    })
    expect(writes).toHaveLength(0)
    expect(await ctx.fs.readText(target)).toBe('local')
  })
})

describe('RootAwareFileSystem mutation routing', () => {
  it('delegates every mutation to the root provider', async () => {
    const calls: string[] = []
    const root = {
      writeText: () => { calls.push('writeText'); return Promise.resolve({ operation: 'create', version: FsVersion('v'), before: null, after: 'x' }) },
      writeBytes: () => { calls.push('writeBytes'); return Promise.resolve({ operation: 'create', version: FsVersion('v') }) },
      editText: () => { calls.push('editText'); return Promise.resolve({ version: FsVersion('v'), before: 'a', after: 'b' }) },
      patchText: () => { calls.push('patchText'); return Promise.resolve({ version: FsVersion('v'), before: 'a', after: 'b' }) },
      deleteFile: () => { calls.push('deleteFile'); return Promise.resolve({ before: null }) },
      moveFile: () => { calls.push('moveFile'); return Promise.resolve({ sourceBefore: null, sourceDeleted: true, destination: { operation: 'create', version: FsVersion('v'), before: null, after: 'x' } }) },
    }
    const dir = mkdtempSync(join(tmpdir(), 'dsh-root-fs-'))
    dirs.push(dir)
    const ctx = new Context()
    ctx.provide('sandboxPolicy', {
      defaultMode: 'workspace-write',
      resolve: () => ({ mode: 'workspace-write', workspaceRoot: dir }),
    } as never)
    ctx.provide('rootAccess', { fsForSession: () => root } as never)
    await ctx.plugin(RootAwareFileSystem, { cwd: dir })

    const target = await ctx.fs.resolve(join(dir, 'target.txt'))
    const policy = { mode: 'danger-full-access' as const, workspaceRoot: dir, sessionId: brandString<SessionId>('root') }
    await ctx.fs.writeText(target, 'x', undefined, undefined, policy)
    await ctx.fs.writeBytes(target, new Uint8Array([1]), undefined, undefined, policy)
    await ctx.fs.editText(target, { oldString: 'a', newString: 'b', replaceAll: false }, undefined, undefined, policy)
    await ctx.fs.patchText(target, [], undefined, undefined, policy)
    await ctx.fs.deleteFile(target, undefined, undefined, policy)
    await ctx.fs.moveFile(target, target, {}, undefined, policy)
    expect(calls).toEqual(['writeText', 'writeBytes', 'editText', 'patchText', 'deleteFile', 'moveFile'])
  })
})
