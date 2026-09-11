// Update-channel config repair for legacy config files before normal command startup.
import { readConfigFileSnapshot, replaceConfigFile } from "../../config/config.js";
import { validateConfigObjectWithPlugins } from "../../config/validation.js";
import { containsAuthoredInclude, isSingleTopLevelIncludeMigration, } from "./shared/include-migration-ownership.js";
import { migrateLegacyConfig } from "./shared/legacy-config-migrate.js";
/** Migrate a legacy config snapshot during update, unless validation blocks it. */
export async function repairLegacyConfigForUpdateChannel(params) {
    const hasAuthoredIncludes = containsAuthoredInclude(params.configSnapshot.parsed);
    const migrated = migrateLegacyConfig(params.configSnapshot.sourceConfig);
    if (!migrated.config) {
        return { snapshot: params.configSnapshot, repaired: false };
    }
    const validated = validateConfigObjectWithPlugins(migrated.config);
    if (!validated.ok) {
        return { snapshot: params.configSnapshot, repaired: false };
    }
    const nextConfig = hasAuthoredIncludes && migrated.sourceConfig ? migrated.sourceConfig : validated.config;
    if (hasAuthoredIncludes &&
        !isSingleTopLevelIncludeMigration({
            parsed: params.configSnapshot.parsed,
            sourceConfig: params.configSnapshot.sourceConfig,
            candidate: nextConfig,
        })) {
        return { snapshot: params.configSnapshot, repaired: false };
    }
    await replaceConfigFile({
        nextConfig,
        baseHash: params.configSnapshot.hash,
        writeOptions: {
            auditOrigin: "doctor",
            allowConfigSizeDrop: true,
            skipOutputLogs: params.jsonMode,
        },
    });
    const snapshot = await readConfigFileSnapshot();
    return { snapshot, repaired: snapshot.valid };
}
