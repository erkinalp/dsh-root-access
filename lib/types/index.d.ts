import { Context, Service } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import type { Session, SessionId } from '@deepseek-ai/dsh-session';
import type { ShellExecSpec } from '@deepseek-ai/dsh-shell';
import type { RootBackendKind } from './backend.ts';
import type { SessionFileSystem } from './types.ts';
export type { RootBackendKind } from './backend.ts';
export { ROOT_ACCESS_ERROR_CODES, RootAccessError } from './errors.ts';
export type { RootAccessErrorCode } from './errors.ts';
export { findExecutable, resolveLaunch } from './backend.ts';
export type { RootFileSystem } from './fs.ts';
export type { SessionFileSystem } from './types.ts';
declare module '@deepseek-ai/cordis' {
    interface Context {
        rootAccess: RootAccessService;
    }
}
/** Plugin configuration. */
export interface Config {
    /** Elevation route; `auto` probes run0, then pkexec, then a configured nspawn root. */
    backend: RootBackendKind;
    /** Prefix argv for `backend: 'command'`, e.g. `['sudo', '-n']`. */
    command: string[];
    /** Root filesystem directory for `backend: 'nspawn'`. */
    nspawnDirectory: string;
    /** Extra argv inserted before the broker entry for `backend: 'nspawn'`. */
    nspawnArgs: string[];
    /** Broker entry override; empty resolves the package's built `helper.js`. */
    helperEntry: string;
    /** Node executable for the broker; empty uses the harness process's own Node. */
    nodePath: string;
    /** How long the user has to complete authentication before the launch fails. */
    startupTimeoutMs: number;
    /** Grace period between the broker's SIGTERM and SIGKILL of a command group. */
    killGraceMs: number;
}
/**
 * Owns root-mode Session registration, broker lifecycle, the private relay
 * socket, and the model-visible privilege context. It is mounted wherever the
 * `root-access` permission preset may be selected; without this service that
 * preset fails loudly instead of silently running as the invoking user.
 */
export declare class RootAccessService extends Service {
    private readonly config;
    static Config: z<Config>;
    /**
     * Startup-guard smoke compatibility. The guard probes `default.apply`, which a
     * bare class answers with `Function.prototype.apply`, then invokes the class
     * without `new`. Mounting through the context makes that probe side-effect
     * free; the real Loader constructs this class directly and never calls this.
     * @param ctx - the composition context to mount the service on.
     * @param config - the plugin configuration.
     */
    static apply(ctx: Context, config: Config): void;
    private readonly helperEntry;
    private readonly relayEntry;
    private readonly nodePath;
    private readonly nodeArgs;
    private readonly marked;
    private readonly sessionsById;
    private readonly brokers;
    private readonly starting;
    private readonly fileSystems;
    private readonly launchDir;
    private readonly socketDir;
    private readonly socketPath;
    private server;
    private closed;
    constructor(ctx: Context, config: Config);
    protected [Service.init](): Promise<void>;
    /**
     * Whether the Session is in root mode, from an explicit mark or from the
     * durable preset the Session currently carries. The preset check keeps the
     * `/permission` command and restored Sessions working without this plugin's
     * own switch path.
     */
    private isRootMode;
    /**
     * Register a Session as root-mode without authenticating yet. The permission
     * preset service calls this when it records or restores the preset; the first
     * command or file operation then authenticates lazily.
     * @param session - the live Session whose preset selects root access.
     */
    mark(session: Session): void;
    /**
     * Remove root-mode registration and stop the Session's broker.
     * @param session - the Session that switched to a non-root preset or is being created again.
     */
    unmark(session: Session): void;
    /**
     * Whether this Session is registered as root-mode.
     * @param sessionId - the branded Session id from the sandbox policy.
     * @returns true when the Session is marked for root access.
     */
    isMarked(sessionId: string): boolean;
    /**
     * Authenticate and start the Session's broker. Idempotent; concurrent calls
     * share one launch.
     * @param session - the Session to elevate.
     */
    activate(session: Session): Promise<void>;
    /**
     * The Session's root filesystem, or undefined when the Session is not in
     * root-mode. Every method authenticates lazily through {@link ensure}.
     * @param session - the calling Session.
     * @returns the provider bound to this Session's broker.
     */
    fsFor(session: Session): SessionFileSystem | undefined;
    /**
     * The root filesystem for a Session id, for consumers that carry the id in a
     * per-call policy rather than a live Session object.
     * @param sessionId - the branded Session id from the sandbox policy.
     * @returns the provider, or undefined when the Session is not in root-mode.
     */
    fsForSession(sessionId: SessionId): SessionFileSystem | undefined;
    /**
     * Build the argv that runs one command through this Session's broker, or
     * undefined when the Session is not in root-mode.
     * @param sessionId - calling Session id from the resolved sandbox policy.
     * @param spec - the resolved shell spec whose command, cwd, env, and stdin
     *   travel to the broker.
     * @returns the relay argv for the executor, or undefined for a normal command.
     */
    relayArgv(sessionId: SessionId, spec: ShellExecSpec): Promise<string[] | undefined>;
    /**
     * Send one filesystem request to the Session's broker.
     * @param sessionId - the branded Session whose broker serves the request.
     * @param method - `fs.*` method name.
     * @param params - JSON-serializable method parameters.
     * @param signal - cancels the local wait; the broker-side operation is unaffected.
     * @returns the broker's typed result.
     */
    call<T>(sessionId: string, method: string, params: unknown, signal?: AbortSignal): Promise<T>;
    /** Stop one Session's broker and forget its registration. */
    private release;
    /** Return the live broker, starting it when necessary. */
    private ensure;
    /** Spawn and authenticate one broker. */
    private start;
    /**
     * Reject a broker that did not acquire uid 0. Subclasses may relax this for
     * a mechanics test; production compositions must keep it.
     * @param ready - the broker's self-reported pid and effective uid.
     */
    protected verifyPrivilege(ready: {
        uid: number;
    }): void;
    /** Serve one relay connection: forward its command to the owning broker. */
    private serveRelay;
    /** Start or stop one relay-owned command. */
    private handleRelay;
    /** The Session's workspace root, which is also the broker's default cwd. */
    private workspaceRoot;
    /** Stop every broker and remove the private directories. */
    private shutdown;
}
export default RootAccessService;
//# sourceMappingURL=index.d.ts.map