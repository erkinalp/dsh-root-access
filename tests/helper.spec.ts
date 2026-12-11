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
 * The broker's own contract: it speaks the frame protocol, serves the local
 * filesystem semantics, runs commands, and terminates them. These tests spawn
 * the helper as the current user because they prove mechanics, not privilege;
 * the uid-0 requirement is a service-level check.
 */
import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { BrokerConnection } from '../src/broker.ts'
import { RootFileSystem } from '../src/fs.ts'

const helperSource = fileURLToPath(new URL('../src/helper.ts', import.meta.url))

interface Harness {
  broker: BrokerConnection
  child: ChildProcessWithoutNullStreams
  dir: string
}

const cleanup: Array<() => void> = []

afterEach(() => {
  while (cleanup.length > 0) cleanup.pop()?.()
})

async function startBroker(cwd: string): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-root-test-'))
  const configPath = join(dir, 'launch.json')
  writeFileSync(configPath, JSON.stringify({ cwd, killGraceMs: 200 }))
  const child = spawn(process.execPath, ['--import', 'tsx/esm', helperSource, 'serve', configPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => { process.stderr.write(chunk) })
  const broker = new BrokerConnection(child)
  await broker.ready
  cleanup.push(() => {
    broker.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { broker, child, dir }
}

describe('root broker', () => {
  it('reports its pid and effective uid', async () => {
    const { broker, child } = await startBroker(tmpdir())
    const ready = await broker.ready
    expect(ready.pid).toBe(child.pid)
    expect(ready.uid).toBe(process.getuid?.())
  })

  it('serves local filesystem semantics: resolve, write, read, edit, list, stat, delete', async () => {
    const { broker, dir } = await startBroker(tmpdir())
    const fs = new RootFileSystem((method, params, signal) => broker.request(method, params, signal), dir)
    const target = await fs.resolve(join(dir, 'notes.txt'))
    expect(target.displayPath).toBe(join(dir, 'notes.txt'))

    const wrote = await fs.writeText(target, 'hello\n')
    expect(wrote.operation).toBe('create')
    expect(wrote.after).toBe('hello\n')
    expect(await fs.readText(target)).toBe('hello\n')

    const edited = await fs.editText(target, { oldString: 'hello', newString: 'world', replaceAll: false })
    expect(edited.after).toBe('world\n')
    expect(await fs.readText(target)).toBe('world\n')

    const listed = await fs.listDir(await fs.resolve(dir))
    expect(listed.map(entry => entry.name)).toContain('notes.txt')

    const info = await fs.stat(target)
    expect(info?.type).toBe('file')
    expect(info?.size).toBe(6)

    const removed = await fs.deleteFile(target)
    expect(removed.before).toBe('world\n')
    expect(await fs.stat(target)).toBeUndefined()
  })

  it('reports a missing file as FS_NOT_FOUND', async () => {
    const { broker, dir } = await startBroker(tmpdir())
    const fs = new RootFileSystem((method, params, signal) => broker.request(method, params, signal), dir)
    const target = await fs.resolve(join(dir, 'absent.txt'))
    await expect(fs.readText(target)).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
  })

  it('runs a command and streams stdout, stderr, and the exit code', async () => {
    const { broker } = await startBroker(tmpdir())
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    const handle = broker.exec(
      { command: 'echo hello; echo oops >&2; exit 7', cwd: tmpdir(), env: {} },
      { stdout: data => stdout.push(data), stderr: data => stderr.push(data) },
    )
    const settled = await handle.done
    expect(Buffer.concat(stdout).toString()).toBe('hello\n')
    expect(Buffer.concat(stderr).toString()).toBe('oops\n')
    expect(settled.code).toBe(7)
    expect(settled.signal).toBeNull()
  })

  it('kills a running command group', async () => {
    const { broker } = await startBroker(tmpdir())
    const handle = broker.exec(
      { command: 'sleep 30', cwd: tmpdir(), env: {} },
      { stdout: () => {}, stderr: () => {} },
    )
    handle.kill()
    const settled = await handle.done
    expect(settled.code === null || settled.signal !== null).toBe(true)
  })

  it('refuses requests after the broker is closed', async () => {
    const { broker } = await startBroker(tmpdir())
    broker.close()
    await expect(broker.request('fs.stat', { target: { targetKey: '/etc/hostname', displayPath: '/etc/hostname' } }))
      .rejects.toMatchObject({ code: 'ROOT_ACCESS_PROTOCOL' })
  })

  it('settles live execs and fails waiters when the broker dies', async () => {
    const { broker, child } = await startBroker(tmpdir())
    let stdout = ''
    const handle = broker.exec(
      { command: 'sleep 30', cwd: tmpdir(), env: {} },
      { stdout: data => { stdout += data.toString() }, stderr: () => {} },
    )
    child.kill('SIGKILL')
    const settled = await handle.done
    expect(settled.code).toBeNull()
    expect(stdout).toBe('')
  })
})

describe('broker channel behavior', () => {
  it('rejects an aborted request and keeps serving', async () => {
    const { broker, dir } = await startBroker(tmpdir())
    const controller = new AbortController()
    const target = { targetKey: dir, displayPath: dir }
    const aborted = broker.request('fs.stat', { target }, controller.signal)
    controller.abort()
    await expect(aborted).rejects.toMatchObject({ code: 'ROOT_ACCESS_PROTOCOL' })
    const ok = await broker.request('fs.stat', { target })
    expect(ok).toBeTruthy()
  })

  it('correlates concurrent requests', async () => {
    const { broker, dir } = await startBroker(tmpdir())
    const target = { targetKey: dir, displayPath: dir }
    const results = await Promise.all([
      broker.request('fs.stat', { target }),
      broker.request('fs.stat', { target }),
      broker.request('fs.stat', { target }),
    ])
    expect(results).toHaveLength(3)
  })

  it('starts with empty diagnostics', async () => {
    const { broker } = await startBroker(tmpdir())
    expect(broker.diagnostics).toBe('')
  })
})
