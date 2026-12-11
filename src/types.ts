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
 * Public types of the root-access capability: the subset of the filesystem
 * seam a session-scoped root provider implements, and the elevation backend
 * vocabulary the service config exposes.
 * @module @deepseek-ai/dsh-root-access/types
 */

import type { FileSystem } from '@deepseek-ai/dsh-fs'
import type { RootBackendKind } from './backend.ts'

export type { RootBackendKind } from './backend.ts'

/**
 * The filesystem operations a root provider serves. It is the `FileSystem`
 * surface without the Cordis service members, so a per-session provider can be
 * a plain object instead of a second registered `ctx.fs` service.
 */
export type SessionFileSystem = Pick<
  FileSystem,
  | 'sandboxMode'
  | 'resolve'
  | 'processPath'
  | 'processPathFromHostPath'
  | 'fileUrl'
  | 'contains'
  | 'stat'
  | 'lstat'
  | 'readText'
  | 'streamText'
  | 'readBytes'
  | 'readByteRange'
  | 'listDir'
  | 'writeText'
  | 'writeBytes'
  | 'editText'
  | 'patchText'
  | 'deleteFile'
  | 'moveFile'
>

/** One elevation backend selection plus its deployment-specific inputs. */
export interface ElevationConfig {
  /** `auto` probes run0, then pkexec, then a configured nspawn root. */
  backend: RootBackendKind
  /** Prefix argv for `backend: 'command'`, e.g. `['sudo', '-n']`. */
  command: readonly string[]
  /** Root filesystem for `backend: 'nspawn'`; empty means unconfigured. */
  nspawnDirectory: string
  /** Extra argv inserted before the broker entry for `backend: 'nspawn'`. */
  nspawnArgs: readonly string[]
}
