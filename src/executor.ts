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
 * Root-aware bash executor. It inherits the sandbox executor's mechanics and
 * configuration verbatim, and changes one thing: when the calling Session is
 * registered for root access, the command is spawned as a user-side relay that
 * forwards it to the Session's uid-0 broker. Every other Session keeps the
 * configured sandbox path.
 * @module @deepseek-ai/dsh-root-access/executor
 */

import { SandboxBashExecutor } from '@deepseek-ai/dsh-bash-sandbox'
import type { ShellExecSpec, ShellExecution, ShellRunResult } from '@deepseek-ai/dsh-shell'
// Type-only: declaration-merges the optional `ctx.rootAccess` service.
import type {} from './index.ts'

/** The bash executor the base bundle mounts in place of the plain sandbox executor. */
export class RootBashExecutor extends SandboxBashExecutor {
  override async execute(spec: ShellExecSpec): Promise<ShellExecution> {
    const sessionId = spec.sandboxPolicy?.sessionId
    const root = this.ctx.get('rootAccess')
    if (sessionId === undefined || root === undefined) return super.execute(spec)
    const argv = await root.relayArgv(sessionId, spec)
    if (argv === undefined) return super.execute(spec)
    const execution = await this.executeArgv(spec, argv)
    return decorate(execution, result => ({
      ...result,
      sandbox: { mode: 'danger-full-access', denied: false },
    }))
  }
}

/** Replace the foreground projection once, keeping the handle's identity. */
function decorate(
  execution: ShellExecution,
  map: (result: ShellRunResult) => ShellRunResult,
): ShellExecution {
  const base = execution.result.bind(execution)
  let projected: Promise<ShellRunResult> | undefined
  execution.result = () => {
    projected ??= base().then(map)
    return projected
  }
  return execution
}

export default RootBashExecutor
