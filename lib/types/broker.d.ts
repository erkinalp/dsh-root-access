/**
 * Harness-side handle on one root broker process. It owns the private pipes,
 * correlates responses to requests, streams one-shot exec output to a sink, and
 * turns broker death into typed failures for every caller still waiting.
 * @module @deepseek-ai/dsh-root-access/broker
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
/** Where one exec's output and completion land. */
export interface ExecSink {
    /** stdout bytes, already decoded. */
    stdout(data: Buffer): void;
    /** stderr bytes, already decoded. */
    stderr(data: Buffer): void;
}
/** A live elevated command. */
export interface ExecHandle {
    /** Broker-side request id. */
    id: number;
    /** Settles with the command's exit code or terminating signal. */
    done: Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
    }>;
    /** Ask the broker to terminate the command's process group. */
    kill(): void;
}
/**
 * One broker connection. All methods are safe to call concurrently; ids keep
 * overlapping filesystem calls and execs separate.
 */
export declare class BrokerConnection {
    private readonly child;
    /** Resolves once the broker reports its pid and effective uid. */
    readonly ready: Promise<{
        pid: number;
        uid: number;
    }>;
    private readonly framer;
    private readonly pending;
    private readonly execs;
    private nextId;
    private stderrTail;
    private closed;
    private writeTail;
    private resolveReady;
    private rejectReady;
    /**
     * @param child - the spawned broker process with all three pipes present.
     */
    constructor(child: ChildProcessWithoutNullStreams);
    /** The broker's most recent stderr, for authentication diagnostics. */
    get diagnostics(): string;
    /**
     * Send one non-exec request and await its result.
     * @param method - `fs.*` method name.
     * @param params - JSON-serializable parameters.
     * @param signal - cancels the local wait; the broker-side operation is unaffected.
     * @returns the broker's result.
     */
    request<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T>;
    /**
     * Start one elevated command.
     * @param params - `{command, cwd, env, stdin}`.
     * @param sink - receives decoded stdout and stderr.
     * @returns the handle used to kill or await the command.
     */
    exec(params: unknown, sink: ExecSink): ExecHandle;
    /** Kill the broker and fail every waiter. */
    close(): void;
    /** Queue one request frame in order. */
    private write;
    /** Decode and route one stdout chunk. */
    private consume;
    /** Dispatch one decoded frame. */
    private route;
    /** Fail every waiter exactly once. */
    private die;
}
//# sourceMappingURL=broker.d.ts.map