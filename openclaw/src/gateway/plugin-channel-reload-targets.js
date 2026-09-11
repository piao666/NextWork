// Gateway channel plugin reload targeting.
// Maps channel/plugin ids and aliases to config path prefixes for hot reload.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
function addNormalizedTarget(targets, value) {
    const normalized = normalizeOptionalString(value);
    if (normalized) {
        targets.add(normalized);
    }
}
/** Lists all config ids that should trigger reload for a channel plugin target. */
export function listChannelPluginConfigTargetIds(target) {
    const targets = new Set();
    addNormalizedTarget(targets, target.channelId);
    addNormalizedTarget(targets, target.pluginId);
    for (const alias of target.aliases ?? []) {
        addNormalizedTarget(targets, alias);
    }
    return targets;
}
/** Returns true when changed config paths affect any target plugin/channel id. */
export function pluginConfigTargetsChanged(targetIds, changedPaths) {
    const prefixes = Array.from(targetIds, (id) => [
        `plugins.entries.${id}`,
        `plugins.installs.${id}`,
    ]).flat();
    return changedPaths.some((path) => prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}.`)));
}
