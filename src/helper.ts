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
 * The root broker. `node lib/helper.js serve <config.json>` runs as uid 0 and
 * serves this session's privileged work over two private pipes: requests
 * arrive on stdin, responses and execution events leave on stdout. The broker
 * reuses `LocalFileSystem` verbatim for path identity, atomic writes, version
 * guards, and error codes, so root file operations behave exactly like local
 * ones; `exec` runs `bash -c` in a dedicated process group so a kill reaches
 * the whole tree.
 * @module @deepseek-ai/dsh-root-access/helper
 */

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { FsError } from '@deepseek-ai/dsh-fs'
import type {
  FsEditRequest,
  FsTarget,
  FsVersion,
  FsWriteIntent,
} from '@deepseek-ai/dsh-fs'
import type { PatchHunk } from '@deepseek-ai/dsh-fs-patch'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { encodeFrame, LineFramer } from './protocol.ts'
import type { RootFrame, RootRequest } from './protocol.ts'

/** Launch configuration written by the harness before elevation. */
interface LaunchConfig {
  /** Default resolution directory for relative paths. */
  cwd: string
  /** Exclusive diff-basis limit for overwrite presentation. */
  diffBasisMaxBytes?: number
  /** Grace period between SIGTERM and SIGKILL for a terminated command group. */
  killGraceMs?: number
}

/** Environment a root command starts from before the caller's map is layered on. */
const ROOT_ENV: Readonly<Record<string, string>> = {
  PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  HOME: '/root',
  USER: 'root',
  LOGNAME: 'root',
  SHELL: '/bin/bash',
  TERM: 'dumb',
  NO_COLOR: '1',
  PAGER: 'cat',
  GIT_PAGER: 'cat',
}

/** One live root command and its termination state. */
interface RunningExec {
  child: ChildProcess
  killed: boolean
  killTimer: NodeJS.Timeout | undefined
}

/** Serialize stdout frames so a fast producer cannot interleave partial lines. */
class FrameWriter {
  private tail: Promise<void> = Promise.resolve()
  private broken = false

  /** Queue one frame; a broken pipe drops later frames instead of throwing. */
  send(frame: RootFrame): void {
    if (this.broken) return
    this.tail = this.tail.then(() => new Promise<void>((resolve) => {
      if (this.broken) { resolve(); return }
      const written = process.stdout.write(encodeFrame(frame))
      if (written) resolve()
      else process.stdout.once('drain', resolve)
    })).catch(() => { this.broken = true })
  }

  /** Resolve once every queued frame has flushed. */
  async flush(): Promise<void> {
    await this.tail
  }
}

/**
 * Start the broker for one launch configuration.
 * @param configPath - absolute path to the JSON launch configuration.
 */
export function serve(configPath: string): void {
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as LaunchConfig
  const fs = new LocalFileSystem(new Context(), {
    cwd: config.cwd,
    diffBasisMaxBytes: config.diffBasisMaxBytes ?? 10 * 1024 * 1024,
  })
  const writer = new FrameWriter()
  const execs = new Map<number, RunningExec>()
  const framer = new LineFramer()

  /** Kill every live command, then stop the broker. */
  const shutdown = (): void => {
    for (const running of execs.values()) {
      killExec(running, 'SIGKILL')
    }
    execs.clear()
    void writer.flush().then(() => process.exit(0))
  }

  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
  process.stdin.on('end', shutdown)
  process.stdin.on('close', shutdown)

  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk: string) => {
    let lines: string[]
    try {
      lines = framer.push(chunk)
    } catch (error: unknown) {
      writer.send({ id: 0, ok: false, error: { code: 'ROOT_ACCESS_PROTOCOL', message: messageOf(error) } })
      process.exitCode = 1
      process.stdin.destroy()
      return
    }
    for (const line of lines) {
      void handleLine(line)
    }
  })

  async function handleLine(line: string): Promise<void> {
    if (line.trim() === '') return
    let request: RootRequest
    try {
      request = JSON.parse(line) as RootRequest
    } catch (error: unknown) {
      writer.send({ id: 0, ok: false, error: { code: 'ROOT_ACCESS_PROTOCOL', message: messageOf(error) } })
      return
    }
    if (request.method === 'exec') {
      startExec(request.id, request.params)
      return
    }
    if (request.method === 'kill') {
      const running = execs.get(request.id)
      if (running !== undefined) killExec(running, 'SIGTERM')
      writer.send({ id: request.id, ok: true, result: null })
      return
    }
    try {
      const result = await dispatchFilesystem(request.method, request.params)
      writer.send({ id: request.id, ok: true, result })
    } catch (error: unknown) {
      writer.send({ id: request.id, ok: false, error: failureOf(error) })
    }
  }

  /**
   * Dispatch one `fs.*` request onto the shared local provider.
   * @param method - request method name.
   * @param params - validated-by-shape parameters from the harness.
   * @returns the JSON-serializable method result.
   */
  async function dispatchFilesystem(method: string, params: unknown): Promise<unknown> {
    const input = (params ?? {}) as Record<string, unknown>
    switch (method) {
      case 'fs.resolve':
        return fs.resolve(input.path as string, {
          ...input.cwd === undefined ? {} : { cwd: input.cwd as string },
        })
      case 'fs.stat':
        return await fs.stat(input.target as FsTarget) ?? null
      case 'fs.lstat':
        return await fs.lstat(input.path as string, {
          ...input.cwd === undefined ? {} : { cwd: input.cwd as string },
        }) ?? null
      case 'fs.list':
        return fs.listDir(input.target as FsTarget)
      case 'fs.readText':
        return fs.readText(input.target as FsTarget)
      case 'fs.readBytes':
        return Buffer.from(await fs.readBytes(input.target as FsTarget, undefined, input.maxBytes as number)).toString('base64')
      case 'fs.readRange':
        return Buffer.from(await fs.readByteRange(input.target as FsTarget, {
          offset: input.offset as number,
          length: input.length as number,
        })).toString('base64')
      case 'fs.write':
        return fs.writeText(
          input.target as FsTarget,
          input.content as string,
          input.expected as FsWriteIntent | undefined,
        )
      case 'fs.writeBytes':
        return fs.writeBytes(
          input.target as FsTarget,
          Buffer.from(input.data as string, 'base64'),
          input.expected as FsWriteIntent | undefined,
        )
      case 'fs.edit':
        return fs.editText(
          input.target as FsTarget,
          input.edit as FsEditRequest,
          input.expected as { version: FsVersion } | undefined,
        )
      case 'fs.patch':
        return fs.patchText(
          input.target as FsTarget,
          input.hunks as readonly PatchHunk[],
          input.expected as { version: FsVersion } | undefined,
        )
      case 'fs.delete':
        return fs.deleteFile(input.target as FsTarget, input.expected as { version: FsVersion } | undefined)
      case 'fs.move':
        return fs.moveFile(
          input.source as FsTarget,
          input.destination as FsTarget,
          input.options as Parameters<LocalFileSystem['moveFile']>[2],
        )
      default:
        throw new FsError(`root broker does not implement "${method}"`, 'FS_IO_ERROR')
    }
  }

  /**
   * Start one root command and stream its output.
   * @param id - request id every event carries.
   * @param params - `{command, cwd, env, stdin}`.
   */
  function startExec(id: number, params: unknown): void {
    const input = (params ?? {}) as Record<string, unknown>
    const command = input.command as string
    const cwd = input.cwd as string
    const env = { ...ROOT_ENV, ...(input.env as Record<string, string> | undefined ?? {}) }
    const child = spawn('bash', ['--noprofile', '--norc', '-c', command], {
      cwd,
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const running: RunningExec = { child, killed: false, killTimer: undefined }
    execs.set(id, running)
    child.stdout.on('data', (chunk: Buffer) => {
      writer.send({ event: 'stdout', id, data: chunk.toString('base64') })
    })
    child.stderr.on('data', (chunk: Buffer) => {
      writer.send({ event: 'stderr', id, data: chunk.toString('base64') })
    })
    if (typeof input.stdin === 'string' && input.stdin.length > 0) {
      child.stdin.end(input.stdin)
    } else {
      child.stdin.end()
    }
    const settle = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (running.killTimer !== undefined) clearTimeout(running.killTimer)
      execs.delete(id)
      writer.send({ event: 'exit', id, code, signal })
    }
    child.on('error', (error: Error) => {
      if (running.killTimer !== undefined) clearTimeout(running.killTimer)
      execs.delete(id)
      writer.send({ id, ok: false, error: { code: 'ROOT_ACCESS_PROTOCOL', message: error.message } })
    })
    child.on('close', (code, signal) => { settle(code, signal) })
  }

  /** Terminate one command's process group, escalating to SIGKILL after a grace period. */
  function killExec(running: RunningExec, signal: NodeJS.Signals): void {
    if (running.killed) return
    running.killed = true
    const pid = running.child.pid
    if (pid === undefined) return
    signalGroup(pid, signal)
    if (signal === 'SIGTERM') {
      running.killTimer = setTimeout(() => { signalGroup(pid, 'SIGKILL') }, config.killGraceMs ?? 3_000)
      running.killTimer.unref()
    }
  }

  writer.send({ event: 'ready', pid: process.pid, uid: process.getuid?.() ?? 0 })
}

/** Signal a detached command's whole process group. */
function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal)
  } catch {
    try { process.kill(pid, signal) } catch {
      // The group and the leader are already gone; nothing left to signal.
    }
  }
}

/** Project a thrown value into the wire failure shape. */
function failureOf(error: unknown): { code: string; message: string } {
  if (error instanceof FsError) return { code: error.code, message: error.message }
  return { code: 'FS_IO_ERROR', message: messageOf(error) }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const invokedDirectly = process.argv[1] !== undefined
  && fileURLToPath(import.meta.url) === process.argv[1]

if (invokedDirectly) {
  const mode = process.argv[2]
  if (mode !== 'serve' || process.argv[3] === undefined) {
    process.stderr.write('root broker: usage: node helper.js serve <config.json>\n')
    process.exit(2)
  }
  try {
    serve(process.argv[3])
  } catch (error: unknown) {
    process.stderr.write(`root broker: ${messageOf(error)}\n`)
    process.exit(1)
  }
}
