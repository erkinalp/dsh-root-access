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
 * Root-aware filesystem provider. It extends the sandbox-enforcing local
 * backend and changes one decision: when the per-call policy names a Session
 * that is registered for root access, the mutation is delegated to that
 * Session's uid-0 provider instead of running as the harness user. Reads stay
 * on the local path; the read tools select the root provider directly.
 * @module @deepseek-ai/dsh-root-access/fs-service
 */

import { SandboxedFileSystem } from '@deepseek-ai/dsh-fs-sandbox'
import type {
  FsDeleteOutcome,
  FsEditOutcome,
  FsEditRequest,
  FsMoveOutcome,
  FsTarget,
  FsVersion,
  FsWriteBytesOutcome,
  FsWriteIntent,
  FsWriteOutcome,
} from '@deepseek-ai/dsh-fs'
import type { PatchHunk } from '@deepseek-ai/dsh-fs-patch'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
// Type-only: declaration-merges the optional `ctx.rootAccess` service.
import type {} from './index.ts'
import type { SessionFileSystem } from './types.ts'

/** The filesystem provider the base bundle mounts in place of the plain sandbox provider. */
export class RootAwareFileSystem extends SandboxedFileSystem {
  override async writeText(
    target: FsTarget,
    content: string,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteOutcome> {
    const root = this.rootFor(sandboxPolicy)
    if (root !== undefined) return root.writeText(target, content, expected, signal)
    return super.writeText(target, content, expected, signal, sandboxPolicy)
  }

  override async writeBytes(
    target: FsTarget,
    data: Uint8Array,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteBytesOutcome> {
    const root = this.rootFor(sandboxPolicy)
    if (root !== undefined) return root.writeBytes(target, data, expected, signal)
    return super.writeBytes(target, data, expected, signal, sandboxPolicy)
  }

  override async editText(
    target: FsTarget,
    edit: FsEditRequest,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    const root = this.rootFor(sandboxPolicy)
    if (root !== undefined) return root.editText(target, edit, expected, signal)
    return super.editText(target, edit, expected, signal, sandboxPolicy)
  }

  override async patchText(
    target: FsTarget,
    hunks: readonly PatchHunk[],
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    const root = this.rootFor(sandboxPolicy)
    if (root !== undefined) return root.patchText(target, hunks, expected, signal)
    return super.patchText(target, hunks, expected, signal, sandboxPolicy)
  }

  override async deleteFile(
    target: FsTarget,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsDeleteOutcome> {
    const root = this.rootFor(sandboxPolicy)
    if (root !== undefined) return root.deleteFile(target, expected, signal)
    return super.deleteFile(target, expected, signal, sandboxPolicy)
  }

  override async moveFile(
    source: FsTarget,
    destination: FsTarget,
    options: Parameters<SandboxedFileSystem['moveFile']>[2],
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsMoveOutcome> {
    const root = this.rootFor(sandboxPolicy)
    if (root !== undefined) return root.moveFile(source, destination, options, signal)
    return super.moveFile(source, destination, options, signal, sandboxPolicy)
  }

  /** Resolve the Session's root provider from the per-call policy. */
  private rootFor(policy: SandboxExecutionPolicy | undefined): SessionFileSystem | undefined {
    const sessionId = policy?.sessionId
    return sessionId === undefined ? undefined : this.ctx.get('rootAccess')?.fsForSession(sessionId)
  }
}

export default RootAwareFileSystem
