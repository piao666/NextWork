// Normalizes markdown table configuration by channel and rendering mode.
import { normalizeChannelId } from "../channels/plugins/index.js";
import { listChannelPlugins } from "../channels/plugins/registry.js";
import { getActivePluginChannelRegistryVersion } from "../plugins/runtime.js";
import { resolveAccountEntry } from "../routing/account-lookup.js";
import { normalizeAccountId } from "../routing/session-key.js";
function buildDefaultTableModes() {
    return new Map(listChannelPlugins()
        .flatMap((plugin) => {
        const defaultMarkdownTableMode = plugin.messaging?.defaultMarkdownTableMode;
        return defaultMarkdownTableMode ? [[plugin.id, defaultMarkdownTableMode]] : [];
    })
        .toSorted(([left], [right]) => left.localeCompare(right)));
}
let cachedDefaultTableModes = null;
let cachedDefaultTableModesRegistryVersion = null;
function getDefaultTableModes() {
    const registryVersion = getActivePluginChannelRegistryVersion();
    if (!cachedDefaultTableModes || cachedDefaultTableModesRegistryVersion !== registryVersion) {
        cachedDefaultTableModes = buildDefaultTableModes();
        cachedDefaultTableModesRegistryVersion = registryVersion;
    }
    return cachedDefaultTableModes;
}
const isMarkdownTableMode = (value) => value === "off" || value === "bullets" || value === "code" || value === "block";
function resolveMarkdownModeFromSection(section, accountId) {
    if (!section) {
        return undefined;
    }
    const normalizedAccountId = normalizeAccountId(accountId);
    const accounts = section.accounts;
    if (accounts && typeof accounts === "object") {
        const match = resolveAccountEntry(accounts, normalizedAccountId);
        const matchMode = match?.markdown?.tables;
        if (isMarkdownTableMode(matchMode)) {
            return matchMode;
        }
    }
    const sectionMode = section.markdown?.tables;
    return isMarkdownTableMode(sectionMode) ? sectionMode : undefined;
}
export function resolveMarkdownTableMode(params) {
    const channel = normalizeChannelId(params.channel);
    const defaultMode = channel ? (getDefaultTableModes().get(channel) ?? "code") : "code";
    let resolved = defaultMode;
    if (channel && params.cfg) {
        const channelsConfig = params.cfg.channels;
        const rootConfig = params.cfg;
        const section = (channelsConfig?.[channel] ?? rootConfig[channel]);
        resolved = resolveMarkdownModeFromSection(section, params.accountId) ?? defaultMode;
    }
    return resolved === "block" && !params.supportsBlockTables ? "code" : resolved;
}
