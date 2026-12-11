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
    id: number;
    /** `exec`, `kill`, or an `fs.*` method. */
    method: string;
    /** Method parameters (JSON-serializable). */
    params?: unknown;
}
/** A failed broker operation: the typed code plus a diagnostic message. */
export interface RootFailure {
    /** A `dsh-fs` error code for `fs.*` methods, or a root-access code. */
    code?: string;
    /** Human-readable diagnostic, including the broker-side path or command. */
    message: string;
}
/** One frame emitted by the broker. */
export type RootFrame = {
    id: number;
    ok: true;
    result: unknown;
} | {
    id: number;
    ok: false;
    error: RootFailure;
} | {
    event: 'ready';
    pid: number;
    uid: number;
} | {
    event: 'stdout';
    id: number;
    data: string;
} | {
    event: 'stderr';
    id: number;
    data: string;
} | {
    event: 'exit';
    id: number;
    code: number | null;
    signal: string | null;
};
/** The largest single frame the channel accepts, in bytes. */
export declare const MAX_FRAME_BYTES: number;
/** Encode one frame as a newline-terminated JSON line. */
export declare function encodeFrame(frame: RootFrame | RootRequest): string;
/**
 * Incremental newline decoder for the broker channel. Partial lines are kept
 * until their terminating newline arrives; an oversized line fails the channel
 * instead of buffering without bound.
 */
export declare class LineFramer {
    private buffer;
    /**
     * Feed one stdout chunk.
     * @param chunk - raw bytes decoded as UTF-8.
     * @returns every complete frame body in this chunk, in order.
     * @throws when one unframed line exceeds {@link MAX_FRAME_BYTES}.
     */
    push(chunk: string): string[];
    /** Drop any buffered partial line (used when the channel closes). */
    reset(): void;
}
//# sourceMappingURL=protocol.d.ts.map