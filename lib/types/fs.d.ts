import type { FsDeleteOutcome, FsDirEntry, FsEditOutcome, FsEditRequest, FsInfo, FsMoveOutcome, FsPathInfo, FsTarget, FsVersion, FsWriteBytesOutcome, FsWriteIntent, FsWriteOutcome } from '@deepseek-ai/dsh-fs';
import type { PatchHunk } from '@deepseek-ai/dsh-fs-patch';
import type { SandboxExecutionPolicy, SandboxMode } from '@deepseek-ai/dsh-sandbox';
import type { SessionFileSystem } from './types.ts';
/** The broker channel one provider uses. */
export type BrokerCall = <T>(method: string, params: unknown, signal?: AbortSignal) => Promise<T>;
/**
 * A session's root filesystem. Construct one per session; the same session
 * always sees the same realpath identities because every call lands on the same
 * broker process.
 */
export declare class RootFileSystem implements SessionFileSystem {
    private readonly call;
    private readonly defaultCwd;
    /**
     * @param call - sends one request to the session's broker.
     * @param defaultCwd - resolution base for relative paths when a caller omits one.
     */
    constructor(call: BrokerCall, defaultCwd: string);
    /** Root access is unconfined by definition; the executor reports the same fact. */
    get sandboxMode(): SandboxMode | undefined;
    /** {@inheritDoc FileSystem.resolve} */
    resolve(path: string, opts?: {
        cwd?: string;
        signal?: AbortSignal;
    }): Promise<FsTarget>;
    /** {@inheritDoc FileSystem.processPath} */
    processPath(target: FsTarget): string;
    /** Host paths and root paths are the same namespace on this backend. */
    processPathFromHostPath(hostPath: string): string | undefined;
    /** {@inheritDoc FileSystem.fileUrl} */
    fileUrl(target: FsTarget): string;
    /** {@inheritDoc FileSystem.contains} */
    contains(parent: FsTarget, child: FsTarget): boolean;
    /** {@inheritDoc FileSystem.stat} */
    stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined>;
    /** {@inheritDoc FileSystem.lstat} */
    lstat(path: string, opts?: {
        cwd?: string;
    }, signal?: AbortSignal): Promise<FsPathInfo | undefined>;
    /** {@inheritDoc FileSystem.readText} */
    readText(target: FsTarget, signal?: AbortSignal): Promise<string>;
    /** {@inheritDoc FileSystem.streamText} */
    streamText(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>>;
    /** {@inheritDoc FileSystem.readBytes} */
    readBytes(target: FsTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array>;
    /** {@inheritDoc FileSystem.readByteRange} */
    readByteRange(target: FsTarget, range: {
        offset: number;
        length: number;
    }, signal?: AbortSignal): Promise<Uint8Array>;
    /** {@inheritDoc FileSystem.listDir} */
    listDir(target: FsTarget, signal?: AbortSignal): Promise<FsDirEntry[]>;
    /** {@inheritDoc FileSystem.writeText} */
    writeText(target: FsTarget, content: string, expected?: FsWriteIntent, signal?: AbortSignal, _sandboxPolicy?: SandboxExecutionPolicy): Promise<FsWriteOutcome>;
    /** {@inheritDoc FileSystem.writeBytes} */
    writeBytes(target: FsTarget, data: Uint8Array, expected?: FsWriteIntent, signal?: AbortSignal, _sandboxPolicy?: SandboxExecutionPolicy): Promise<FsWriteBytesOutcome>;
    /** {@inheritDoc FileSystem.editText} */
    editText(target: FsTarget, edit: FsEditRequest, expected?: {
        version: FsVersion;
    }, signal?: AbortSignal, _sandboxPolicy?: SandboxExecutionPolicy): Promise<FsEditOutcome>;
    /** {@inheritDoc FileSystem.patchText} */
    patchText(target: FsTarget, hunks: readonly PatchHunk[], expected?: {
        version: FsVersion;
    }, signal?: AbortSignal, _sandboxPolicy?: SandboxExecutionPolicy): Promise<FsEditOutcome>;
    /** {@inheritDoc FileSystem.deleteFile} */
    deleteFile(target: FsTarget, expected?: {
        version: FsVersion;
    }, signal?: AbortSignal, _sandboxPolicy?: SandboxExecutionPolicy): Promise<FsDeleteOutcome>;
    /** {@inheritDoc FileSystem.moveFile} */
    moveFile(source: FsTarget, destination: FsTarget, options: {
        hunks?: readonly PatchHunk[];
        expectedSource?: {
            version: FsVersion;
        };
        expectedDestination?: FsWriteIntent;
    }, signal?: AbortSignal, _sandboxPolicy?: SandboxExecutionPolicy): Promise<FsMoveOutcome>;
    /** Send one request, translating broker filesystem failures into `FsError`. */
    private invoke;
}
//# sourceMappingURL=fs.d.ts.map