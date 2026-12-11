/**
 * Root-aware filesystem provider. It extends the sandbox-enforcing local
 * backend and changes one decision: when the per-call policy names a Session
 * that is registered for root access, the mutation is delegated to that
 * Session's uid-0 provider instead of running as the harness user. Reads stay
 * on the local path; the read tools select the root provider directly.
 * @module @deepseek-ai/dsh-root-access/fs-service
 */
import { SandboxedFileSystem } from '@deepseek-ai/dsh-fs-sandbox';
import type { FsDeleteOutcome, FsEditOutcome, FsEditRequest, FsMoveOutcome, FsTarget, FsVersion, FsWriteBytesOutcome, FsWriteIntent, FsWriteOutcome } from '@deepseek-ai/dsh-fs';
import type { PatchHunk } from '@deepseek-ai/dsh-fs-patch';
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox';
/** The filesystem provider the base bundle mounts in place of the plain sandbox provider. */
export declare class RootAwareFileSystem extends SandboxedFileSystem {
    writeText(target: FsTarget, content: string, expected?: FsWriteIntent, signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy): Promise<FsWriteOutcome>;
    writeBytes(target: FsTarget, data: Uint8Array, expected?: FsWriteIntent, signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy): Promise<FsWriteBytesOutcome>;
    editText(target: FsTarget, edit: FsEditRequest, expected?: {
        version: FsVersion;
    }, signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy): Promise<FsEditOutcome>;
    patchText(target: FsTarget, hunks: readonly PatchHunk[], expected?: {
        version: FsVersion;
    }, signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy): Promise<FsEditOutcome>;
    deleteFile(target: FsTarget, expected?: {
        version: FsVersion;
    }, signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy): Promise<FsDeleteOutcome>;
    moveFile(source: FsTarget, destination: FsTarget, options: Parameters<SandboxedFileSystem['moveFile']>[2], signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy): Promise<FsMoveOutcome>;
    /** Resolve the Session's root provider from the per-call policy. */
    private rootFor;
}
export default RootAwareFileSystem;
//# sourceMappingURL=fs-service.d.ts.map