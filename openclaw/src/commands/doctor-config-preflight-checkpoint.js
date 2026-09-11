import { hashRuntimeConfigValue } from "../config/runtime-snapshot.js";
import { resolveStateMigrationConfigInput } from "./doctor/shared/legacy-config-state-migration-input.js";
export function resolveMigrationCheckpointIdentity(params) {
    if (!params.snapshot.valid || !params.pluginMigrationFingerprint) {
        return null;
    }
    const stateMigrationInput = resolveStateMigrationConfigInput({
        snapshot: params.snapshot,
        baseConfig: params.baseConfig,
    });
    const effectiveConfig = stateMigrationInput?.cfg ?? params.baseConfig;
    const pluginDoctorConfig = stateMigrationInput?.pluginDoctorConfig ?? effectiveConfig;
    return {
        effectiveConfigFingerprint: hashRuntimeConfigValue(effectiveConfig),
        pluginDoctorConfigFingerprint: hashRuntimeConfigValue(pluginDoctorConfig),
        pluginMigrationFingerprint: params.pluginMigrationFingerprint,
    };
}
export function migrationCheckpointIdentitiesMatch(left, right) {
    return (left !== null &&
        right !== null &&
        left.effectiveConfigFingerprint === right.effectiveConfigFingerprint &&
        left.pluginDoctorConfigFingerprint === right.pluginDoctorConfigFingerprint &&
        left.pluginMigrationFingerprint === right.pluginMigrationFingerprint);
}
