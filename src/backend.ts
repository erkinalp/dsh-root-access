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
 * Elevation backends. One backend argv starts the root broker: `run0` (the
 * systemd-native default), `pkexec`, `systemd-nspawn` for a container root
 * world, or a deployment-supplied prefix such as `sudo -n` or a site wrapper.
 * `auto` prefers the first executable the host actually carries, so a session
 * is never offered an elevation route that cannot start.
 * @module @deepseek-ai/dsh-root-access/backend
 */

import { accessSync, constants as fsConstants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { RootAccessError } from './errors.ts'

/** The elevation route a deployment selects. */
export type RootBackendKind = 'auto' | 'run0' | 'pkexec' | 'nspawn' | 'command'

/** How one backend starts the broker. */
export interface LaunchInput {
  /** Selected route; `auto` probes run0, then pkexec, then nspawn. */
  kind: RootBackendKind
  /** Prefix argv for `kind: 'command'`, e.g. `['sudo', '-n']`. */
  command: readonly string[]
  /** Root filesystem for `kind: 'nspawn'`; empty means not configured. */
  nspawnDirectory: string
  /** Extra argv inserted before the helper for `kind: 'nspawn'`. */
  nspawnArgs: readonly string[]
  /** Absolute Node executable the broker itself runs under. */
  node: string
  /** Loader arguments inserted before the broker entry (tsx for a source launch). */
  nodeArgs: readonly string[]
  /** Absolute path to the built broker entry. */
  helper: string
  /** Absolute path to the JSON launch configuration the broker reads. */
  configPath: string
  /** Stable suffix for the transient unit name. */
  unitName: string
}

/** The exact argv that starts the broker, plus the route actually used. */
export interface ResolvedLaunch {
  /** Backend name for diagnostics: `run0`, `pkexec`, `nspawn`, or the command prefix's basename. */
  backend: string
  /** Full argv; argv[0] is the elevation program. */
  argv: string[]
}

/**
 * Locate an executable on the current PATH without spawning it.
 * @param name - bare executable name.
 * @param pathValue - PATH value; defaults to `process.env.PATH`.
 * @returns the absolute executable path, or undefined when absent.
 */
export function findExecutable(name: string, pathValue = process.env.PATH ?? ''): string | undefined {
  for (const directory of pathValue.split(delimiter)) {
    if (directory === '') continue
    const candidate = join(directory, name)
    try {
      accessSync(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      // Not executable here; keep looking on the rest of PATH.
    }
  }
  return undefined
}

/**
 * Resolve the one backend the session will use.
 * @param input - route selection plus the exact broker paths.
 * @returns the elevation argv and the route name.
 * @throws {RootAccessError} `ROOT_ACCESS_UNAVAILABLE` when the selected or
 *   probed executable does not exist, or the selected route is unconfigured.
 */
export function resolveLaunch(input: LaunchInput): ResolvedLaunch {
  const suffix = [input.node, ...input.nodeArgs, input.helper, 'serve', input.configPath]
  switch (input.kind) {
    case 'command': {
      if (input.command.length === 0) {
        throw new RootAccessError(
          'root-access: backend "command" requires a non-empty elevated command prefix (for example ["sudo", "-n"])',
          'ROOT_ACCESS_UNAVAILABLE',
        )
      }
      const [program, ...rest] = input.command as [string, ...string[]]
      return { backend: basename(program), argv: [program, ...rest, ...suffix] }
    }
    case 'run0':
      return { backend: 'run0', argv: [requireExecutable('run0'), '--pipe', `--unit=dsh-root-${input.unitName}`, ...suffix] }
    case 'pkexec':
      return { backend: 'pkexec', argv: [requireExecutable('pkexec'), ...suffix] }
    case 'nspawn': {
      if (input.nspawnDirectory === '') {
        throw new RootAccessError(
          'root-access: backend "nspawn" requires a root filesystem directory (nspawnDirectory)',
          'ROOT_ACCESS_UNAVAILABLE',
        )
      }
      return {
        backend: 'nspawn',
        argv: [
          requireExecutable('systemd-nspawn'), '--quiet', '--pipe',
          '--directory', input.nspawnDirectory, ...input.nspawnArgs, ...suffix,
        ],
      }
    }
    case 'auto': {
      const run0 = findExecutable('run0')
      if (run0 !== undefined) return { backend: 'run0', argv: [run0, '--pipe', `--unit=dsh-root-${input.unitName}`, ...suffix] }
      const pkexec = findExecutable('pkexec')
      if (pkexec !== undefined) return { backend: 'pkexec', argv: [pkexec, ...suffix] }
      const nspawn = findExecutable('systemd-nspawn')
      if (nspawn !== undefined && input.nspawnDirectory !== '') {
        return {
          backend: 'nspawn',
          argv: [
            nspawn, '--quiet', '--pipe', '--directory', input.nspawnDirectory, ...input.nspawnArgs, ...suffix,
          ],
        }
      }
      throw new RootAccessError(
        'root-access: no elevation route is available. Install systemd-run0 (systemd >= 254), '
        + 'pkexec (polkit), or configure nspawnDirectory for systemd-nspawn. '
        + `Searched PATH: ${process.env.PATH ?? ''}`,
        'ROOT_ACCESS_UNAVAILABLE',
      )
    }
    /* v8 ignore next 2 -- RootBackendKind is a closed union; this is the exhaustiveness guard. */
    default:
      throw new RootAccessError(`root-access: unknown backend ${JSON.stringify(input.kind)}`, 'ROOT_ACCESS_UNAVAILABLE')
  }
}

function requireExecutable(name: string): string {
  const found = findExecutable(name)
  if (found === undefined) {
    throw new RootAccessError(
      `root-access: backend requires "${name}" on PATH; searched ${process.env.PATH ?? ''}`,
      'ROOT_ACCESS_UNAVAILABLE',
    )
  }
  return found
}

function basename(path: string): string {
  const separator = path.lastIndexOf('/')
  return separator === -1 ? path : path.slice(separator + 1)
}
