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
 * Session-scoped filesystem provider over the root broker. It mirrors the
 * `dsh-fs` Service Definition method for method; the broker runs
 * `LocalFileSystem` as uid 0, so target identity (realpath), atomic writes,
 * version guards, line-ending preservation, and error codes are the same as the
 * local provider's.
 * @module @deepseek-ai/dsh-root-access/fs
 */

import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { FS_ERROR_CODES, FsError } from '@deepseek-ai/dsh-fs'
import type {
  FsDeleteOutcome,
  FsDirEntry,
  FsEditOutcome,
  FsEditRequest,
  FsInfo,
  FsMoveOutcome,
  FsPathInfo,
  FsTarget,
  FsVersion,
  FsWriteBytesOutcome,
  FsWriteIntent,
  FsWriteOutcome,
} from '@deepseek-ai/dsh-fs'
import type { PatchHunk } from '@deepseek-ai/dsh-fs-patch'
import type { SandboxExecutionPolicy, SandboxMode } from '@deepseek-ai/dsh-sandbox'
import { BrokerOperationError } from './errors.ts'
import type { SessionFileSystem } from './types.ts'

const fsCodes = new Set<string>(FS_ERROR_CODES)

/** The broker channel one provider uses. */
export type BrokerCall = <T>(method: string, params: unknown, signal?: AbortSignal) => Promise<T>

/**
 * A session's root filesystem. Construct one per session; the same session
 * always sees the same realpath identities because every call lands on the same
 * broker process.
 */
export class RootFileSystem implements SessionFileSystem {
  /**
   * @param call - sends one request to the session's broker.
   * @param defaultCwd - resolution base for relative paths when a caller omits one.
   */
  constructor(
    private readonly call: BrokerCall,
    private readonly defaultCwd: string,
  ) {}

  /** Root access is unconfined by definition; the executor reports the same fact. */
  get sandboxMode(): SandboxMode | undefined {
    return 'danger-full-access'
  }

  /** {@inheritDoc FileSystem.resolve} */
  async resolve(path: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<FsTarget> {
    return this.invoke('fs.resolve', { path, cwd: opts?.cwd ?? this.defaultCwd }, opts?.signal)
  }

  /** {@inheritDoc FileSystem.processPath} */
  processPath(target: FsTarget): string {
    return String(target.targetKey)
  }

  /** Host paths and root paths are the same namespace on this backend. */
  processPathFromHostPath(hostPath: string): string | undefined {
    return hostPath
  }

  /** {@inheritDoc FileSystem.fileUrl} */
  fileUrl(target: FsTarget): string {
    return pathToFileURL(this.processPath(target)).href
  }

  /** {@inheritDoc FileSystem.contains} */
  contains(parent: FsTarget, child: FsTarget): boolean {
    const path = posix.relative(this.processPath(parent), this.processPath(child))
    return path === '' || (!path.startsWith('../') && path !== '..' && !posix.isAbsolute(path))
  }

  /** {@inheritDoc FileSystem.stat} */
  async stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined> {
    return await this.invoke('fs.stat', { target }, signal) ?? undefined
  }

  /** {@inheritDoc FileSystem.lstat} */
  async lstat(path: string, opts?: { cwd?: string }, signal?: AbortSignal): Promise<FsPathInfo | undefined> {
    return await this.invoke('fs.lstat', { path, cwd: opts?.cwd ?? this.defaultCwd }, signal) ?? undefined
  }

  /** {@inheritDoc FileSystem.readText} */
  readText(target: FsTarget, signal?: AbortSignal): Promise<string> {
    return this.invoke('fs.readText', { target }, signal)
  }

  /** {@inheritDoc FileSystem.streamText} */
  async streamText(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>> {
    // The broker transfers one bounded text value; chunk it for the streaming
    // consumer instead of holding a second copy in the channel.
    const text = await this.readText(target, signal)
    // oxlint-disable-next-line typescript/require-await -- an async generator must be async to produce AsyncIterable
    return (async function* chunks() {
      const size = 64 * 1024
      for (let offset = 0; offset < text.length; offset += size) {
        signal?.throwIfAborted()
        yield text.slice(offset, offset + size)
      }
      if (text.length === 0) yield ''
    })()
  }

  /** {@inheritDoc FileSystem.readBytes} */
  async readBytes(target: FsTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array> {
    const encoded = await this.invoke<string>('fs.readBytes', { target, maxBytes }, signal)
    return Buffer.from(encoded, 'base64')
  }

  /** {@inheritDoc FileSystem.readByteRange} */
  async readByteRange(target: FsTarget, range: { offset: number; length: number }, signal?: AbortSignal): Promise<Uint8Array> {
    const encoded = await this.invoke<string>('fs.readRange', { target, ...range }, signal)
    return Buffer.from(encoded, 'base64')
  }

  /** {@inheritDoc FileSystem.listDir} */
  listDir(target: FsTarget, signal?: AbortSignal): Promise<FsDirEntry[]> {
    return this.invoke('fs.list', { target }, signal)
  }

  /** {@inheritDoc FileSystem.writeText} */
  writeText(
    target: FsTarget,
    content: string,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    _sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteOutcome> {
    return this.invoke('fs.write', { target, content, expected }, signal)
  }

  /** {@inheritDoc FileSystem.writeBytes} */
  writeBytes(
    target: FsTarget,
    data: Uint8Array,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    _sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteBytesOutcome> {
    return this.invoke('fs.writeBytes', { target, data: Buffer.from(data).toString('base64'), expected }, signal)
  }

  /** {@inheritDoc FileSystem.editText} */
  editText(
    target: FsTarget,
    edit: FsEditRequest,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    _sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    return this.invoke('fs.edit', { target, edit, expected }, signal)
  }

  /** {@inheritDoc FileSystem.patchText} */
  patchText(
    target: FsTarget,
    hunks: readonly PatchHunk[],
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    _sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    return this.invoke('fs.patch', { target, hunks, expected }, signal)
  }

  /** {@inheritDoc FileSystem.deleteFile} */
  deleteFile(
    target: FsTarget,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    _sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsDeleteOutcome> {
    return this.invoke('fs.delete', { target, expected }, signal)
  }

  /** {@inheritDoc FileSystem.moveFile} */
  moveFile(
    source: FsTarget,
    destination: FsTarget,
    options: {
      hunks?: readonly PatchHunk[]
      expectedSource?: { version: FsVersion }
      expectedDestination?: FsWriteIntent
    },
    signal?: AbortSignal,
    _sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsMoveOutcome> {
    return this.invoke('fs.move', { source, destination, options }, signal)
  }

  /** Send one request, translating broker filesystem failures into `FsError`. */
  private async invoke<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    try {
      return await this.call<T>(method, params, signal)
    } catch (error: unknown) {
      if (error instanceof BrokerOperationError && fsCodes.has(error.remoteCode)) {
        throw new FsError(error.message, error.remoteCode as FsError['code'])
      }
      throw error
    }
  }
}
