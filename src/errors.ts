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
 * Structured failures for root acquisition and the broker channel. Codes are
 * stable so a tool result can distinguish "this host cannot elevate" from
 * "authentication was refused" from "the broker violated the protocol".
 * @module @deepseek-ai/dsh-root-access/errors
 */

import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Every root-access failure code. */
export const ROOT_ACCESS_ERROR_CODES = [
  'ROOT_ACCESS_UNAVAILABLE',
  'ROOT_ACCESS_AUTH_FAILED',
  'ROOT_ACCESS_PROTOCOL',
  'ROOT_ACCESS_TIMEOUT',
  'ROOT_ACCESS_NOT_ARMED',
] as const

/** One root-access failure code. */
export type RootAccessErrorCode = typeof ROOT_ACCESS_ERROR_CODES[number]

/** A typed root-access failure carrying its stable code through `tool/result`. */
export class RootAccessError extends HarnessError {
  override readonly code: RootAccessErrorCode

  /**
   * @param message - what failed and the concrete next step.
   * @param code - the failure class consumers route on.
   * @param options - the backend or protocol failure as `cause`.
   */
  constructor(message: string, code: RootAccessErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'RootAccessError'
    this.code = code
  }
}

/**
 * A broker operation that failed on the root side. The wire carries either a
 * `dsh-fs` error code (`FS_*`) or a root-access code; consumers rethrow the
 * filesystem ones as {@link FsError} so existing tool error handling applies.
 */
export class BrokerOperationError extends RootAccessError {
  /**
   * @param message - broker-side diagnostic.
   * @param remoteCode - the exact code the broker reported.
   */
  constructor(message: string, readonly remoteCode: string) {
    super(message, remoteCode.startsWith('ROOT_ACCESS_') ? remoteCode as RootAccessErrorCode : 'ROOT_ACCESS_PROTOCOL')
    this.name = 'BrokerOperationError'
  }
}
