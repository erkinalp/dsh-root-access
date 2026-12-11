/**
 * Root-aware bash executor. It inherits the sandbox executor's mechanics and
 * configuration verbatim, and changes one thing: when the calling Session is
 * registered for root access, the command is spawned as a user-side relay that
 * forwards it to the Session's uid-0 broker. Every other Session keeps the
 * configured sandbox path.
 * @module @deepseek-ai/dsh-root-access/executor
 */
import { SandboxBashExecutor } from '@deepseek-ai/dsh-bash-sandbox';
import type { ShellExecSpec, ShellExecution } from '@deepseek-ai/dsh-shell';
/** The bash executor the base bundle mounts in place of the plain sandbox executor. */
export declare class RootBashExecutor extends SandboxBashExecutor {
    execute(spec: ShellExecSpec): Promise<ShellExecution>;
}
export default RootBashExecutor;
//# sourceMappingURL=executor.d.ts.map