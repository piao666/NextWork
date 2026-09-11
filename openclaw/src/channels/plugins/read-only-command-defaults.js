/**
 * Read-only channel command default resolver.
 *
 * Reads native command/skill defaults from installed plugin manifests without loading plugins.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveStateDir, STATE_DIR } from "../../config/paths.js";
import { isBlockedObjectKey } from "../../infra/prototype-keys.js";
import { isInstalledPluginEnabled } from "../../plugins/installed-plugin-index.js";
import { resolvePluginMetadataSnapshot } from "../../plugins/plugin-metadata-snapshot.js";
const SAFE_MANIFEST_CHANNEL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
/**
 * Returns whether a manifest channel id is safe for own-property lookup.
 */
export function isSafeManifestChannelId(channelId) {
    return SAFE_MANIFEST_CHANNEL_ID_PATTERN.test(channelId) && !isBlockedObjectKey(channelId);
}
/**
 * Reads an own record property while blocking prototype-polluting keys.
 */
export function readOwnRecordValue(record, key) {
    if (isBlockedObjectKey(key) || !Object.hasOwn(record, key)) {
        return undefined;
    }
    return record[key];
}
/**
 * Normalizes manifest command defaults down to supported boolean fields.
 */
export function normalizeChannelCommandDefaults(value) {
    if (!value) {
        return undefined;
    }
    const nativeCommandsAutoEnabled = typeof value.nativeCommandsAutoEnabled === "boolean"
        ? value.nativeCommandsAutoEnabled
        : undefined;
    const nativeSkillsAutoEnabled = typeof value.nativeSkillsAutoEnabled === "boolean" ? value.nativeSkillsAutoEnabled : undefined;
    if (nativeCommandsAutoEnabled === undefined && nativeSkillsAutoEnabled === undefined) {
        return undefined;
    }
    const defaults = {};
    if (nativeCommandsAutoEnabled !== undefined) {
        defaults.nativeCommandsAutoEnabled = nativeCommandsAutoEnabled;
    }
    if (nativeSkillsAutoEnabled !== undefined) {
        defaults.nativeSkillsAutoEnabled = nativeSkillsAutoEnabled;
    }
    return defaults;
}
/**
 * Resolves command defaults from enabled installed plugin metadata without loading plugins.
 */
export function resolveReadOnlyChannelCommandDefaults(channelId, options) {
    const normalizedChannelId = normalizeOptionalString(channelId) ?? "";
    if (!normalizedChannelId || !isSafeManifestChannelId(normalizedChannelId)) {
        return undefined;
    }
    const env = options.env ?? process.env;
    const resolvedSnapshot = resolvePluginMetadataSnapshot({
        config: options.config,
        stateDir: options.stateDir !== undefined &&
            options.stateDir === (env === process.env ? STATE_DIR : resolveStateDir(env))
            ? undefined
            : options.stateDir,
        workspaceDir: options.workspaceDir,
        env,
        allowWorkspaceScopedCurrent: true,
    });
    for (const record of resolvedSnapshot.plugins) {
        if (!record.channels.includes(normalizedChannelId)) {
            continue;
        }
        if (!isInstalledPluginEnabled(resolvedSnapshot.index, record.id, options.config)) {
            continue;
        }
        // Manifest channelConfigs are untrusted object data, so read the channel key
        // through the guarded helper instead of indexing directly.
        const channelConfigValue = record.channelConfigs
            ? readOwnRecordValue(record.channelConfigs, normalizedChannelId)
            : undefined;
        const channelConfig = channelConfigValue &&
            typeof channelConfigValue === "object" &&
            !Array.isArray(channelConfigValue)
            ? channelConfigValue
            : undefined;
        const catalogCommands = record.channelCatalogMeta?.id === normalizedChannelId
            ? record.channelCatalogMeta.commands
            : undefined;
        const commands = normalizeChannelCommandDefaults(channelConfig?.commands ?? catalogCommands);
        if (commands) {
            return commands;
        }
    }
    return undefined;
}
