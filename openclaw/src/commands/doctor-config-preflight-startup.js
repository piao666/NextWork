import { setActiveDegradedPlugins } from "../plugins/runtime-degraded-state.js";
import { migrationCheckpointIdentitiesMatch, resolveMigrationCheckpointIdentity, } from "./doctor-config-preflight-checkpoint.js";
import { formatStartupPluginVerificationFailure, refreshStartupPluginQuarantine, runStartupUpgradeConvergence, } from "./doctor-config-preflight-plugin-verification.js";
import { formatStartupMigrationFailure, throwStartupMigrationIdentityChanged, throwStartupMigrationRefusal, } from "./doctor-startup-migration-refusal.js";
/** Completes startup checkpointing and plugin verification after state migration has run. */
export async function completeStartupMigrationPreflight(params) {
    if ((params.shouldRecordStateCheckpoint || params.shouldRecordStartupCheckpoint) &&
        params.startupMigrationHeartbeatError) {
        throw params.startupMigrationHeartbeatError instanceof Error
            ? params.startupMigrationHeartbeatError
            : new Error("OpenClaw startup migration lease heartbeat failed.");
    }
    if (params.shouldRecordStateCheckpoint &&
        params.stateMigrationsAllowed &&
        params.freshConfigGuardAllowed &&
        params.startupMigrationWarnings.length === 0 &&
        params.snapshot.valid) {
        if (!params.migrationCheckpoint) {
            throw new Error("OpenClaw state migration checkpoint module was not loaded.");
        }
        params.migrationCheckpoint.recordSuccessfulStateMigrations({
            env: params.startupMigrationEnv,
            identity: params.migrationCheckpointIdentity,
            lease: params.startupMigrationLease,
        });
    }
    if (params.gatewayStartupCheckpointRequired) {
        if (params.startupMigrationWarnings.length > 0) {
            throwStartupMigrationRefusal(formatStartupMigrationFailure({
                warnings: [...params.startupMigrationWarnings],
                blockers: [],
            }));
        }
        if (params.shouldRecordStartupCheckpoint && !params.snapshot.valid) {
            throwStartupMigrationRefusal(formatStartupMigrationFailure({
                warnings: [],
                blockers: ['OpenClaw config is invalid; run "openclaw doctor --fix" before startup.'],
            }));
        }
        setActiveDegradedPlugins([]);
        if (params.snapshot.valid) {
            const pluginConvergence = params.shouldRecordStartupCheckpoint
                ? await runStartupUpgradeConvergence({
                    cfg: params.baseConfig,
                    env: process.env,
                    ...(params.measure ? { measure: params.measure } : {}),
                })
                : await refreshStartupPluginQuarantine({
                    cfg: params.baseConfig,
                    env: process.env,
                    ...(params.measure ? { measure: params.measure } : {}),
                });
            setActiveDegradedPlugins(pluginConvergence.quarantinedPlugins);
            if (pluginConvergence.blockingDiagnostic) {
                throwStartupMigrationRefusal(formatStartupPluginVerificationFailure(pluginConvergence.blockingDiagnostic));
            }
            if (params.shouldRecordStartupCheckpoint) {
                const convergedSnapshotRead = await params.readConfigSnapshotForPreflight(false);
                const convergedBaseConfig = convergedSnapshotRead.snapshot.sourceConfig ??
                    convergedSnapshotRead.snapshot.config ??
                    {};
                const convergedIdentity = resolveMigrationCheckpointIdentity({
                    snapshot: convergedSnapshotRead.snapshot,
                    baseConfig: convergedBaseConfig,
                    pluginMigrationFingerprint: convergedSnapshotRead.pluginMigrationFingerprint,
                });
                if (!migrationCheckpointIdentitiesMatch(params.migrationCheckpointIdentity, convergedIdentity)) {
                    throwStartupMigrationIdentityChanged();
                }
            }
        }
    }
    if (params.shouldRecordStartupCheckpoint) {
        if (!params.migrationCheckpoint) {
            throw new Error("OpenClaw startup migration checkpoint module was not loaded.");
        }
        params.migrationCheckpoint.recordSuccessfulStartupMigrations({
            env: params.startupMigrationEnv,
            identity: params.migrationCheckpointIdentity,
            lease: params.startupMigrationLease,
        });
    }
}
