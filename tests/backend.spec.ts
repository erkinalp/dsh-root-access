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
 * Elevation-route resolution: the concrete argv each backend starts, `auto`
 * preference order, and the loud failures for unconfigured or missing routes.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findExecutable, resolveLaunch } from '../src/backend.ts'

const dirs: string[] = []
const originalPath = process.env.PATH

afterEach(() => {
  process.env.PATH = originalPath
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

function input(overrides: Partial<Parameters<typeof resolveLaunch>[0]> = {}) {
  return {
    kind: 'command' as const,
    command: ['env'],
    nspawnDirectory: '',
    nspawnArgs: [],
    node: '/usr/bin/node',
    nodeArgs: [],
    helper: '/opt/dsh/helper.js',
    configPath: '/tmp/launch.json',
    unitName: 'session',
    ...overrides,
  }
}

/** Put exactly these executables on PATH for the duration of one test. */
function fakePath(names: readonly string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-root-bin-'))
  dirs.push(dir)
  for (const name of names) {
    const file = join(dir, name)
    writeFileSync(file, '#!/bin/sh\nexit 0\n')
    chmodSync(file, 0o755)
  }
  process.env.PATH = dir
  return dir
}

describe('elevation route', () => {
  it('finds an executable on PATH and reports a missing one', () => {
    expect(findExecutable('node')).toBeDefined()
    expect(findExecutable('definitely-not-a-real-executable')).toBeUndefined()
    expect(findExecutable('node', '')).toBeUndefined()
    expect(findExecutable('node', `:${process.env.PATH ?? ''}`)).toBeDefined()
  })

  it('builds the command-prefix argv with the broker entry', () => {
    expect(resolveLaunch(input())).toEqual({
      backend: 'env',
      argv: ['env', '/usr/bin/node', '/opt/dsh/helper.js', 'serve', '/tmp/launch.json'],
    })
  })

  it('rejects an empty command prefix', () => {
    expect(() => resolveLaunch(input({ command: [] }))).toThrow(/requires a non-empty elevated command prefix/)
  })

  it('builds a run0 transient-unit argv', () => {
    const bin = fakePath(['run0'])
    expect(resolveLaunch(input({ kind: 'run0' }))).toEqual({
      backend: 'run0',
      argv: [join(bin, 'run0'), '--pipe', '--unit=dsh-root-session', '/usr/bin/node', '/opt/dsh/helper.js', 'serve', '/tmp/launch.json'],
    })
  })

  it('rejects a missing run0', () => {
    fakePath([])
    expect(() => resolveLaunch(input({ kind: 'run0' }))).toThrow(/requires "run0" on PATH/)
  })

  it('builds a pkexec argv and inserts loader arguments', () => {
    const bin = fakePath(['pkexec'])
    expect(resolveLaunch(input({ kind: 'pkexec', nodeArgs: ['--import', 'loader'] }))).toEqual({
      backend: 'pkexec',
      argv: [join(bin, 'pkexec'), '/usr/bin/node', '--import', 'loader', '/opt/dsh/helper.js', 'serve', '/tmp/launch.json'],
    })
  })

  it('requires a root filesystem for nspawn and then passes it through', () => {
    const bin = fakePath(['systemd-nspawn'])
    expect(() => resolveLaunch(input({ kind: 'nspawn' }))).toThrow(/requires a root filesystem directory/)
    expect(resolveLaunch(input({ kind: 'nspawn', nspawnDirectory: '/srv/root', nspawnArgs: ['--bind-ro=/opt'] }))).toEqual({
      backend: 'nspawn',
      argv: [
        join(bin, 'systemd-nspawn'), '--quiet', '--pipe', '--directory', '/srv/root', '--bind-ro=/opt',
        '/usr/bin/node', '/opt/dsh/helper.js', 'serve', '/tmp/launch.json',
      ],
    })
  })

  it('auto prefers run0, then pkexec, then nspawn', () => {
    const bin = fakePath(['run0', 'pkexec', 'systemd-nspawn'])
    expect(resolveLaunch(input({ kind: 'auto' })).argv[0]).toBe(join(bin, 'run0'))
    fakePath([])
    expect(() => resolveLaunch(input({ kind: 'auto' }))).toThrow(/no elevation route/)
  })

  it('auto fails loudly when no route exists', () => {
    fakePath([])
    expect(() => resolveLaunch(input({ kind: 'auto' }))).toThrow(/no elevation route is available/)
  })
})
