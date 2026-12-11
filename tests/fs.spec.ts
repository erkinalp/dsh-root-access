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
 * The root filesystem provider's full surface against a live broker: identity
 * helpers, byte windows, streaming, byte writes, patches, moves, and typed
 * error mapping.
 */
import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { FsError } from '@deepseek-ai/dsh-fs'
import { BrokerConnection } from '../src/broker.ts'
import { RootFileSystem } from '../src/fs.ts'

const helperSource = fileURLToPath(new URL('../src/helper.ts', import.meta.url))
const cleanup: Array<() => void> = []

afterEach(() => {
  while (cleanup.length > 0) cleanup.pop()?.()
})

async function mount(): Promise<{ fs: RootFileSystem; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-root-fs-surface-'))
  const configPath = join(dir, 'launch.json')
  writeFileSync(configPath, JSON.stringify({ cwd: dir }))
  const child: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    ['--import', 'tsx/esm', helperSource, 'serve', configPath],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  )
  const broker = new BrokerConnection(child)
  await broker.ready
  cleanup.push(() => {
    broker.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { fs: new RootFileSystem((method, params, signal) => broker.request(method, params, signal), dir), dir }
}

describe('RootFileSystem surface', () => {
  it('exposes canonical identity helpers', async () => {
    const { fs, dir } = await mount()
    const parent = await fs.resolve(dir)
    const child = await fs.resolve(join(dir, 'a.txt'))
    expect(fs.processPath(parent)).toBe(dir)
    expect(fs.processPathFromHostPath('/etc/hosts')).toBe('/etc/hosts')
    expect(fs.fileUrl(child)).toBe(pathToFileURL(join(dir, 'a.txt')).href)
    expect(fs.contains(parent, child)).toBe(true)
    expect(fs.contains(child, parent)).toBe(false)
    expect(fs.sandboxMode).toBe('danger-full-access')
  })

  it('reads byte windows, streams text, and writes raw bytes', async () => {
    const { fs, dir } = await mount()
    const target = await fs.resolve(join(dir, 'bytes.bin'))
    writeFileSync(join(dir, 'bytes.bin'), 'abcdef')
    expect(Buffer.from(await fs.readByteRange(target, { offset: 1, length: 3 })).toString()).toBe('bcd')
    expect(Buffer.from(await fs.readBytes(target, undefined, 6)).toString()).toBe('abcdef')

    const text = await fs.resolve(join(dir, 'text.txt'))
    writeFileSync(join(dir, 'text.txt'), 'hello world')
    const chunks: string[] = []
    for await (const chunk of await fs.streamText(text)) chunks.push(chunk)
    expect(chunks.join('')).toBe('hello world')

    const empty = await fs.resolve(join(dir, 'empty.txt'))
    writeFileSync(join(dir, 'empty.txt'), '')
    const emptyChunks: string[] = []
    for await (const chunk of await fs.streamText(empty)) emptyChunks.push(chunk)
    expect(emptyChunks).toEqual([''])

    const bytes = await fs.resolve(join(dir, 'written.bin'))
    await fs.writeBytes(bytes, new Uint8Array([0, 1, 2]))
    expect(Buffer.from(await fs.readBytes(bytes, undefined, 3))).toEqual(Buffer.from([0, 1, 2]))
  })

  it('lstat reports a symlink without following it', async () => {
    const { fs, dir } = await mount()
    writeFileSync(join(dir, 'target.txt'), 'x')
    symlinkSync(join(dir, 'target.txt'), join(dir, 'link.txt'))
    expect((await fs.lstat(join(dir, 'link.txt')))?.type).toBe('symlink')
  })

  it('applies a patch hunk and moves a file', async () => {
    const { fs, dir } = await mount()
    const target = await fs.resolve(join(dir, 'patched.txt'))
    await fs.writeText(target, 'a\nb\nc\n')
    const patched = await fs.patchText(target, [
      { lineNumber: 2, oldLines: ['b'], newLines: ['B'], isEndOfFile: false },
    ])
    expect(patched.after).toBe('a\nB\nc\n')

    const source = await fs.resolve(join(dir, 'source.txt'))
    await fs.writeText(source, 'moved\n')
    const destination = await fs.resolve(join(dir, 'destination.txt'))
    const moved = await fs.moveFile(source, destination, {})
    expect(moved.destination.operation).toBe('create')
    expect(moved.sourceDeleted).toBe(true)
    expect(await fs.readText(destination)).toBe('moved\n')
  })

  it('maps broker filesystem failures onto FsError', async () => {
    const { fs, dir } = await mount()
    const missing = await fs.resolve(join(dir, 'nope.txt'))
    await expect(fs.readText(missing)).rejects.toBeInstanceOf(FsError)
    await expect(fs.readText(missing)).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
  })
})
