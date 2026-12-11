/**
 * Structured failures for root acquisition and the broker channel. Codes are
 * stable so a tool result can distinguish "this host cannot elevate" from
 * "authentication was refused" from "the broker violated the protocol".
 * @module @deepseek-ai/dsh-root-access/errors
 */
import { HarnessError } from '@deepseek-ai/dsh-llm';
/** Every root-access failure code. */
export declare const ROOT_ACCESS_ERROR_CODES: readonly ["ROOT_ACCESS_UNAVAILABLE", "ROOT_ACCESS_AUTH_FAILED", "ROOT_ACCESS_PROTOCOL", "ROOT_ACCESS_TIMEOUT", "ROOT_ACCESS_NOT_ARMED"];
/** One root-access failure code. */
export type RootAccessErrorCode = typeof ROOT_ACCESS_ERROR_CODES[number];
/** A typed root-access failure carrying its stable code through `tool/result`. */
export declare class RootAccessError extends HarnessError {
    readonly code: RootAccessErrorCode;
    /**
     * @param message - what failed and the concrete next step.
     * @param code - the failure class consumers route on.
     * @param options - the backend or protocol failure as `cause`.
     */
    constructor(message: string, code: RootAccessErrorCode, options?: ErrorOptions);
}
/**
 * A broker operation that failed on the root side. The wire carries either a
 * `dsh-fs` error code (`FS_*`) or a root-access code; consumers rethrow the
 * filesystem ones as {@link FsError} so existing tool error handling applies.
 */
export declare class BrokerOperationError extends RootAccessError {
    readonly remoteCode: string;
    /**
     * @param message - broker-side diagnostic.
     * @param remoteCode - the exact code the broker reported.
     */
    constructor(message: string, remoteCode: string);
}
//# sourceMappingURL=errors.d.ts.map