// Doctor legacy config issue finder that combines core, channel, and plugin rules.
import { collectChannelLegacyConfigRules } from "../../../channels/plugins/legacy-config.js";
import { findLegacyConfigIssues } from "../../../config/legacy.js";
import { withPluginMetadataSnapshotScope } from "../../../plugins/current-plugin-metadata-snapshot.js";
import { collectDoctorConfigRepairPluginIds, listPluginDoctorLegacyConfigRules, } from "../../../plugins/doctor-contract-registry.js";
import { listDoctorConfiguredChannelIds } from "./configured-channel-ids.js";
function collectConfiguredChannelIds(raw) {
    return new Set(listDoctorConfiguredChannelIds(raw, { configEntryPolicy: "raw" }));
}
function collectPluginLegacyConfigRules(raw, touchedPaths) {
    const channelIds = collectConfiguredChannelIds(raw);
    const pluginIds = collectDoctorConfigRepairPluginIds(raw, touchedPaths).filter((pluginId) => !channelIds.has(pluginId));
    if (pluginIds.length === 0) {
        return [];
    }
    return listPluginDoctorLegacyConfigRules({ config: raw, pluginIds });
}
/** Find legacy config issues using core rules plus relevant channel/plugin doctor contracts. */
export function findDoctorLegacyConfigIssues(raw, sourceRaw, touchedPaths) {
    return findLegacyConfigIssues(raw, sourceRaw, [
        ...collectChannelLegacyConfigRules(raw, touchedPaths),
        ...collectPluginLegacyConfigRules(raw, touchedPaths),
    ], touchedPaths);
}
export function addDoctorLegacyIssues(snapshot, pluginMetadataSnapshot) {
    if (!snapshot.exists) {
        return snapshot;
    }
    const resolvedRaw = snapshot.sourceConfig ?? snapshot.config ?? {};
    const collect = () => {
        const sourceRaw = snapshot.parsed ?? resolvedRaw;
        const legacyIssues = findDoctorLegacyConfigIssues(resolvedRaw, sourceRaw);
        return legacyIssues.length === 0 ? snapshot : { ...snapshot, legacyIssues };
    };
    return pluginMetadataSnapshot
        ? withPluginMetadataSnapshotScope(pluginMetadataSnapshot, collect, { config: resolvedRaw })
        : collect();
}
