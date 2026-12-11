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

/** Frame encoding and incremental line framing for the broker channel. */
import { describe, expect, it } from 'vitest'
import { encodeFrame, LineFramer } from '../src/protocol.ts'

describe('protocol', () => {
  it('encodes one newline-terminated JSON frame', () => {
    expect(encodeFrame({ id: 1, ok: true, result: null })).toBe('{"id":1,"ok":true,"result":null}\n')
  })

  it('buffers partial lines until their newline arrives', () => {
    const framer = new LineFramer()
    expect(framer.push('{"a"')).toEqual([])
    expect(framer.push(':1}\n{"b":2}\n')).toEqual(['{"a":1}', '{"b":2}'])
  })

  it('drops a buffered partial line on reset', () => {
    const framer = new LineFramer()
    framer.push('partial')
    framer.reset()
    expect(framer.push('next\n')).toEqual(['next'])
  })
})
