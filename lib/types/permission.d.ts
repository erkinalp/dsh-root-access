/**
 * Self-contained permission preset service. The stock DSH preset table has no
 * concept of privilege, so this subclass accepts an `elevation: root` entry,
 * authenticates the Session before its switch settles, and marks restored
 * Sessions. It replaces the base `permission` row, so a stock 0.2/0.3 host
 * needs no core patch.
 * @module dsh-root-access/permission
 */
import { Context, Service } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import PermissionPresetService from '@deepseek-ai/dsh-permission-presets';
import type { Config as BaseConfig, PermissionPresetSetRequest, PermissionSelection, PresetSpec } from '@deepseek-ai/dsh-permission-presets';
import type { Session } from '@deepseek-ai/dsh-session';
/** One preset whose selection may require root elevation. */
export interface ElevationPresetSpec extends PresetSpec {
    /** Privilege the preset requires before its knobs are written. */
    elevation?: 'root';
}
/** Plugin config: the base table plus the optional elevation marker. */
export interface Config extends BaseConfig {
    /** The preset table; entries may carry `elevation: root`. */
    presets: Record<string, ElevationPresetSpec>;
}
/** The permission service the bundle mounts in place of the stock one. */
export declare class RootAccessPermissionService extends PermissionPresetService {
    static Config: z<Schemastery.ObjectS<NoInfer<{
        presets: z<import("@deepseek-ai/cosmokit").Dict<{
            sandbox?: "read-only" | "workspace-write" | "danger-full-access" | null;
            approval?: "ask" | "never" | null;
            name?: string | null;
            description?: string | null;
            elevation?: "root" | null;
        } & import("@deepseek-ai/cosmokit").Dict, string>, import("@deepseek-ai/cosmokit").Dict<Schemastery.ObjectT<NoInfer<{
            sandbox: z<"read-only" | "workspace-write" | "danger-full-access", "read-only" | "workspace-write" | "danger-full-access", "defined">;
            approval: z<"ask" | "never", "ask" | "never", "defined">;
            name: z<string, string, "plain">;
            description: z<string, string, "plain">;
            elevation: z<"root", "root", "plain">;
        }>>, string>, "defined">;
        defaultPreset: z<string, string, "volatile">;
    }>>, Schemastery.ObjectT<NoInfer<{
        presets: z<import("@deepseek-ai/cosmokit").Dict<{
            sandbox?: "read-only" | "workspace-write" | "danger-full-access" | null;
            approval?: "ask" | "never" | null;
            name?: string | null;
            description?: string | null;
            elevation?: "root" | null;
        } & import("@deepseek-ai/cosmokit").Dict, string>, import("@deepseek-ai/cosmokit").Dict<Schemastery.ObjectT<NoInfer<{
            sandbox: z<"read-only" | "workspace-write" | "danger-full-access", "read-only" | "workspace-write" | "danger-full-access", "defined">;
            approval: z<"ask" | "never", "ask" | "never", "defined">;
            name: z<string, string, "plain">;
            description: z<string, string, "plain">;
            elevation: z<"root", "root", "plain">;
        }>>, string>, "defined">;
        defaultPreset: z<string, string, "volatile">;
    }>>, "plain">;
    /**
     * @param ctx - composition context carrying shell, approval, sessions, and projections.
     * @param config - the preset table, with optional elevation markers.
     */
    constructor(ctx: Context, config: Config);
    /**
     * Switch a Session programmatically, authenticating first when the target
     * preset requires it. A failed authentication leaves the previous preset.
     * @param session - the Session the switch belongs to.
     * @param name - the preset to switch to.
     */
    set(session: Session, name: string): Promise<void>;
    /**
     * Switch one live Session through the Remote path. The switch records the
     * preset immediately and starts authentication; a failure is retried and
     * reported by the first command that needs root.
     * @param request - live target Session and the preset name to switch to.
     * @returns the Session's current selection after the switch.
     */
    setPreset(request: PermissionPresetSetRequest): PermissionSelection;
    protected [Service.init](): Promise<void>;
}
export default RootAccessPermissionService;
//# sourceMappingURL=permission.d.ts.map