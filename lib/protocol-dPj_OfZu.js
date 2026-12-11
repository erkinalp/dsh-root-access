/*
 * dsh-root-access — per-session root access for DeepSeek Harness.
 * Copyright (C) 2026 the dsh-root-access authors
 *
 * This file is part of dsh-root-access and is distributed under the terms of
 * the Mozilla Public License, version 2.0. See LICENSE.
 *
 * SPDX-License-Identifier: MPL-2.0
 */
//#region lib/types/protocol.js
/** The largest single frame the channel accepts, in bytes. */
const MAX_FRAME_BYTES = 64 * 1024 * 1024;
/** Encode one frame as a newline-terminated JSON line. */
function encodeFrame(frame) {
	return `${JSON.stringify(frame)}\n`;
}
/**
* Incremental newline decoder for the broker channel. Partial lines are kept
* until their terminating newline arrives; an oversized line fails the channel
* instead of buffering without bound.
*/
var LineFramer = class {
	buffer = "";
	/**
	* Feed one stdout chunk.
	* @param chunk - raw bytes decoded as UTF-8.
	* @returns every complete frame body in this chunk, in order.
	* @throws when one unframed line exceeds {@link MAX_FRAME_BYTES}.
	*/
	push(chunk) {
		this.buffer += chunk;
		const lines = [];
		let newline = this.buffer.indexOf("\n");
		while (newline !== -1) {
			lines.push(this.buffer.slice(0, newline));
			this.buffer = this.buffer.slice(newline + 1);
			newline = this.buffer.indexOf("\n");
		}
		if (this.buffer.length > 67108864) throw new Error(`root-access: broker frame exceeds ${MAX_FRAME_BYTES} bytes`);
		return lines;
	}
	/** Drop any buffered partial line (used when the channel closes). */
	reset() {
		this.buffer = "";
	}
};
//#endregion
export { encodeFrame as n, LineFramer as t };
