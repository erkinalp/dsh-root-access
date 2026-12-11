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
 * Harness-side handle on one root broker process. It owns the private pipes,
 * correlates responses to requests, streams one-shot exec output to a sink, and
 * turns broker death into typed failures for every caller still waiting.
 * @module @deepseek-ai/dsh-root-access/broker
 */

import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { BrokerOperationError, RootAccessError } from './errors.ts'
import { encodeFrame, LineFramer } from './protocol.ts'
import type { RootFrame, RootFailure, RootRequest } from './protocol.ts'

/** Where one exec's output and completion land. */
export interface ExecSink {
  /** stdout bytes, already decoded. */
  stdout(data: Buffer): void
  /** stderr bytes, already decoded. */
  stderr(data: Buffer): void
}

/** A live elevated command. */
export interface ExecHandle {
  /** Broker-side request id. */
  id: number
  /** Settles with the command's exit code or terminating signal. */
  done: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
  /** Ask the broker to terminate the command's process group. */
  kill(): void
}

/** Pending non-exec request. */
interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
  detach(): void
}

/** Pending exec. */
interface PendingExec {
  sink: ExecSink
  resolve(value: { code: number | null; signal: NodeJS.Signals | null }): void
}

/**
 * One broker connection. All methods are safe to call concurrently; ids keep
 * overlapping filesystem calls and execs separate.
 */
export class BrokerConnection {
  /** Resolves once the broker reports its pid and effective uid. */
  readonly ready: Promise<{ pid: number; uid: number }>
  private readonly framer = new LineFramer()
  private readonly pending = new Map<number, Pending>()
  private readonly execs = new Map<number, PendingExec>()
  private nextId = 1
  private stderrTail = ''
  private closed = false
  private writeTail: Promise<void> = Promise.resolve()
  private resolveReady!: (value: { pid: number; uid: number }) => void
  private rejectReady!: (error: Error) => void

  /**
   * @param child - the spawned broker process with all three pipes present.
   */
  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { this.consume(chunk) })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-8_192)
    })
    child.on('error', (error: Error) => { this.die(error) })
    child.on('exit', (code, signal) => {
      this.die(new RootAccessError(
        `root-access: broker exited (${signal ?? `code ${code ?? 'unknown'}`})${this.stderrTail.trim() === '' ? '' : `: ${this.stderrTail.trim()}`}`,
        'ROOT_ACCESS_AUTH_FAILED',
      ))
    })
  }

  /** The broker's most recent stderr, for authentication diagnostics. */
  get diagnostics(): string {
    return this.stderrTail
  }

  /**
   * Send one non-exec request and await its result.
   * @param method - `fs.*` method name.
   * @param params - JSON-serializable parameters.
   * @param signal - cancels the local wait; the broker-side operation is unaffected.
   * @returns the broker's result.
   */
  request<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.closed) {
        reject(new RootAccessError('root-access: broker is closed', 'ROOT_ACCESS_PROTOCOL'))
        return
      }
      const id = this.nextId++
      const onAbort = (): void => {
        this.pending.delete(id)
        reject(new RootAccessError(`root-access: ${method} aborted`, 'ROOT_ACCESS_PROTOCOL'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, {
        resolve: (value) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(value as T)
        },
        reject: (error) => {
          signal?.removeEventListener('abort', onAbort)
          reject(error)
        },
        detach: () => { signal?.removeEventListener('abort', onAbort) },
      })
      this.write({ id, method, params })
    })
  }

  /**
   * Start one elevated command.
   * @param params - `{command, cwd, env, stdin}`.
   * @param sink - receives decoded stdout and stderr.
   * @returns the handle used to kill or await the command.
   */
  exec(params: unknown, sink: ExecSink): ExecHandle {
    const id = this.nextId++
    const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      this.execs.set(id, { sink, resolve })
    })
    this.write({ id, method: 'exec', params })
    return {
      id,
      done,
      kill: () => { this.write({ id, method: 'kill' }) },
    }
  }

  /** Kill the broker and fail every waiter. */
  close(): void {
    if (this.closed) return
    this.die(new RootAccessError('root-access: broker was shut down', 'ROOT_ACCESS_PROTOCOL'))
    try { this.child.kill('SIGTERM') } catch {
      // Already gone.
    }
  }

  /** Queue one request frame in order. */
  private write(frame: RootRequest): void {
    this.writeTail = this.writeTail.then(() => new Promise<void>((resolve) => {
      if (this.closed || this.child.stdin.destroyed) { resolve(); return }
      if (this.child.stdin.write(encodeFrame(frame))) resolve()
      else this.child.stdin.once('drain', resolve)
    })).catch(() => {
      // A dead pipe surfaces through `die`; later frames are ignored.
    })
  }

  /** Decode and route one stdout chunk. */
  private consume(chunk: string): void {
    let lines: string[]
    try {
      lines = this.framer.push(chunk)
    } catch (error: unknown) {
      this.die(new RootAccessError(`root-access: ${error instanceof Error ? error.message : String(error)}`, 'ROOT_ACCESS_PROTOCOL'))
      return
    }
    for (const line of lines) {
      if (line.trim() === '') continue
      let frame: RootFrame
      try {
        frame = JSON.parse(line) as RootFrame
      } catch (error: unknown) {
        this.die(new RootAccessError(`root-access: malformed broker frame: ${String(error)}`, 'ROOT_ACCESS_PROTOCOL'))
        return
      }
      this.route(frame)
    }
  }

  /** Dispatch one decoded frame. */
  private route(frame: RootFrame): void {
    if ('event' in frame) {
      if (frame.event === 'ready') {
        this.resolveReady({ pid: frame.pid, uid: frame.uid })
        return
      }
      if (frame.event === 'exit') {
        const exec = this.execs.get(frame.id)
        if (exec !== undefined) {
          this.execs.delete(frame.id)
          exec.resolve({ code: frame.code, signal: frame.signal as NodeJS.Signals | null })
        }
        return
      }
      const exec = this.execs.get(frame.id)
      if (exec === undefined) return
      if (frame.event === 'stdout') exec.sink.stdout(Buffer.from(frame.data, 'base64'))
      else exec.sink.stderr(Buffer.from(frame.data, 'base64'))
      return
    }
    const pending = this.pending.get(frame.id)
    if (pending === undefined) return
    this.pending.delete(frame.id)
    if (frame.ok) pending.resolve(frame.result)
    else pending.reject(failureToError(frame.error))
  }

  /** Fail every waiter exactly once. */
  private die(error: Error): void {
    if (this.closed) return
    this.closed = true
    this.rejectReady(error)
    for (const pending of this.pending.values()) {
      pending.detach()
      pending.reject(error)
    }
    this.pending.clear()
    for (const exec of this.execs.values()) exec.resolve({ code: null, signal: null })
    this.execs.clear()
  }
}

/** Project a wire failure onto a typed error, preserving the remote code. */
function failureToError(failure: RootFailure): Error {
  return new BrokerOperationError(failure.message, failure.code ?? 'ROOT_ACCESS_PROTOCOL')
}
