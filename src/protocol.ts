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
 * Wire vocabulary for the private channel between the harness process and a
 * per-session root broker. Frames are newline-delimited JSON over two private
 * pipes: the broker's stdin carries requests, its stdout carries responses and
 * execution events. A request id correlates every frame.
 * @module @deepseek-ai/dsh-root-access/protocol
 */

/** One method request the harness sends to the broker. */
export interface RootRequest {
  /** Correlation id, unique per harness connection. */
  id: number
  /** `exec`, `kill`, or an `fs.*` method. */
  method: string
  /** Method parameters (JSON-serializable). */
  params?: unknown
}

/** A failed broker operation: the typed code plus a diagnostic message. */
export interface RootFailure {
  /** A `dsh-fs` error code for `fs.*` methods, or a root-access code. */
  code?: string
  /** Human-readable diagnostic, including the broker-side path or command. */
  message: string
}

/** One frame emitted by the broker. */
export type RootFrame =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: RootFailure }
  | { event: 'ready'; pid: number; uid: number }
  | { event: 'stdout'; id: number; data: string }
  | { event: 'stderr'; id: number; data: string }
  | { event: 'exit'; id: number; code: number | null; signal: string | null }

/** The largest single frame the channel accepts, in bytes. */
export const MAX_FRAME_BYTES = 64 * 1024 * 1024

/** Encode one frame as a newline-terminated JSON line. */
export function encodeFrame(frame: RootFrame | RootRequest): string {
  return `${JSON.stringify(frame)}\n`
}

/**
 * Incremental newline decoder for the broker channel. Partial lines are kept
 * until their terminating newline arrives; an oversized line fails the channel
 * instead of buffering without bound.
 */
export class LineFramer {
  private buffer = ''

  /**
   * Feed one stdout chunk.
   * @param chunk - raw bytes decoded as UTF-8.
   * @returns every complete frame body in this chunk, in order.
   * @throws when one unframed line exceeds {@link MAX_FRAME_BYTES}.
   */
  push(chunk: string): string[] {
    this.buffer += chunk
    const lines: string[] = []
    let newline = this.buffer.indexOf('\n')
    while (newline !== -1) {
      lines.push(this.buffer.slice(0, newline))
      this.buffer = this.buffer.slice(newline + 1)
      newline = this.buffer.indexOf('\n')
    }
    if (this.buffer.length > MAX_FRAME_BYTES) {
      throw new Error(`root-access: broker frame exceeds ${MAX_FRAME_BYTES} bytes`)
    }
    return lines
  }

  /** Drop any buffered partial line (used when the channel closes). */
  reset(): void {
    this.buffer = ''
  }
}
