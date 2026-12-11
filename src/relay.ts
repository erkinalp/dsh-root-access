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
 * User-side bridge for one elevated command. The harness spawns this relay
 * inside its normal subprocess machinery, so timeouts, output capture, spill
 * files, and kill escalation keep working; the relay forwards the command to
 * the session's root broker over the service's private Unix socket and copies
 * the broker's frames onto its own stdio.
 * @module @deepseek-ai/dsh-root-access/relay
 */

import { readFileSync, unlinkSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { connect } from 'node:net'
import { encodeFrame, LineFramer } from './protocol.ts'
import type { RootFrame, RootRequest } from './protocol.ts'

/** One request the harness wrote for this relay. */
interface RelayRequest {
  /** Session whose broker owns the command. */
  sessionId: string
  /** Command source, run through `bash -c` by the broker. */
  command: string
  /** Working directory in the root world. */
  cwd: string
  /** Environment entries layered over the broker's root baseline. */
  env: Record<string, string>
}

/** Correlation id of the single exec this relay owns. */
const EXEC_ID = 1

/**
 * Run one relay until the command settles.
 * @param socketPath - the service's private socket.
 * @param requestPath - JSON request file written by the harness; unlinked after reading.
 */
export function relay(socketPath: string, requestPath: string): void {
  const request = JSON.parse(readFileSync(requestPath, 'utf8')) as RelayRequest
  unlinkSync(requestPath)
  const socket = connect(socketPath)
  let finished = false
  // The harness closes stdin after writing the command's input, so a blocking
  // read of fd 0 settles before the first request and cannot race it.
  const stdin = readFileSync(0, 'utf8')

  const framer = new LineFramer()
  const write = (frame: RootRequest | RootFrame): void => {
    if (!socket.destroyed) socket.write(encodeFrame(frame))
  }
  const finish = (code: number | null, signal: string | null): void => {
    if (finished) return
    finished = true
    // The socket would otherwise keep the event loop alive after the command
    // settled, so the harness would wait for a close that never comes.
    socket.destroy()
    if (code !== null) {
      process.exitCode = code
      return
    }
    if (signal !== null) {
      // Reproduce the command's signal death so the executor reports `signal`
      // instead of an opaque exit code. Flush the copied streams first.
      process.stdout.write('', () => {
        try { process.kill(process.pid, signal) } catch { process.exitCode = 128 }
      })
    }
  }

  const terminate = (signal: NodeJS.Signals): void => {
    write({ id: EXEC_ID, method: 'kill' })
    setTimeout(() => { process.exit(128 + 15) }, 250).unref()
    void signal
  }
  process.on('SIGTERM', () => { terminate('SIGTERM') })
  process.on('SIGINT', () => { terminate('SIGINT') })

  socket.on('connect', () => {
    write({
      id: EXEC_ID,
      method: 'exec',
      sessionId: request.sessionId,
      params: { command: request.command, cwd: request.cwd, env: request.env, stdin },
    } as RootRequest)
  })
  socket.on('data', (chunk) => {
    for (const line of framer.push(chunk.toString('utf8'))) {
      if (line.trim() === '') continue
      const frame = JSON.parse(line) as RootFrame
      if ('event' in frame) {
        if (frame.event === 'stdout') process.stdout.write(Buffer.from(frame.data, 'base64'))
        else if (frame.event === 'stderr') process.stderr.write(Buffer.from(frame.data, 'base64'))
        else if (frame.event === 'exit') finish(frame.code, frame.signal)
      } else if (frame.id === EXEC_ID && !frame.ok) {
        process.stderr.write(`${frame.error.message}\n`)
        process.exitCode = 1
        finished = true
        socket.destroy()
      }
    }
  })
  socket.on('error', (error: Error) => {
    process.stderr.write(`root-access relay: ${error.message}\n`)
    process.exitCode = 1
    finished = true
    socket.destroy()
  })
  socket.on('close', () => {
    if (!finished) {
      process.stderr.write('root-access relay: broker connection closed before the command settled\n')
      process.exitCode = 1
    }
  })
}

const invokedDirectly = process.argv[1] !== undefined
  && fileURLToPath(import.meta.url) === process.argv[1]

if (invokedDirectly) {
  const socketPath = process.argv[2]
  const requestPath = process.argv[3]
  if (socketPath === undefined || requestPath === undefined) {
    process.stderr.write('root-access relay: usage: node relay.js <socket> <request.json>\n')
    process.exit(2)
  }
  try {
    relay(socketPath, requestPath)
  } catch (error: unknown) {
    process.stderr.write(`root-access relay: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  }
}
