/** The elevation route a deployment selects. */
export type RootBackendKind = 'auto' | 'run0' | 'pkexec' | 'nspawn' | 'command';
/** How one backend starts the broker. */
export interface LaunchInput {
    /** Selected route; `auto` probes run0, then pkexec, then nspawn. */
    kind: RootBackendKind;
    /** Prefix argv for `kind: 'command'`, e.g. `['sudo', '-n']`. */
    command: readonly string[];
    /** Root filesystem for `kind: 'nspawn'`; empty means not configured. */
    nspawnDirectory: string;
    /** Extra argv inserted before the helper for `kind: 'nspawn'`. */
    nspawnArgs: readonly string[];
    /** Absolute Node executable the broker itself runs under. */
    node: string;
    /** Loader arguments inserted before the broker entry (tsx for a source launch). */
    nodeArgs: readonly string[];
    /** Absolute path to the built broker entry. */
    helper: string;
    /** Absolute path to the JSON launch configuration the broker reads. */
    configPath: string;
    /** Stable suffix for the transient unit name. */
    unitName: string;
}
/** The exact argv that starts the broker, plus the route actually used. */
export interface ResolvedLaunch {
    /** Backend name for diagnostics: `run0`, `pkexec`, `nspawn`, or the command prefix's basename. */
    backend: string;
    /** Full argv; argv[0] is the elevation program. */
    argv: string[];
}
/**
 * Locate an executable on the current PATH without spawning it.
 * @param name - bare executable name.
 * @param pathValue - PATH value; defaults to `process.env.PATH`.
 * @returns the absolute executable path, or undefined when absent.
 */
export declare function findExecutable(name: string, pathValue?: string): string | undefined;
/**
 * Resolve the one backend the session will use.
 * @param input - route selection plus the exact broker paths.
 * @returns the elevation argv and the route name.
 * @throws {RootAccessError} `ROOT_ACCESS_UNAVAILABLE` when the selected or
 *   probed executable does not exist, or the selected route is unconfigured.
 */
export declare function resolveLaunch(input: LaunchInput): ResolvedLaunch;
//# sourceMappingURL=backend.d.ts.map