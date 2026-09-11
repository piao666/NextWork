/**
 * Channel setup plugin registry.
 *
 * Resolves loaded or bundled setup plugins for onboarding flows.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { getActivePluginChannelRegistry, requireActivePluginRegistry, } from "../../plugins/runtime.js";
import { CHAT_CHANNEL_ORDER } from "../registry.js";
import { listBundledChannelSetupPlugins } from "./bundled.js";
function dedupeSetupPlugins(plugins) {
    const seen = new Set();
    const resolved = [];
    for (const plugin of plugins) {
        const id = normalizeOptionalString(plugin.id) ?? "";
        if (!id || seen.has(id)) {
            continue;
        }
        seen.add(id);
        resolved.push(plugin);
    }
    return resolved;
}
function sortChannelSetupPlugins(plugins) {
    return dedupeSetupPlugins(plugins).toSorted((a, b) => {
        const indexA = CHAT_CHANNEL_ORDER.indexOf(a.id);
        const indexB = CHAT_CHANNEL_ORDER.indexOf(b.id);
        // Keep setup screens in explicit plugin order, then known built-in order,
        // then stable extension id order.
        const orderA = a.meta.order ?? (indexA === -1 ? 999 : indexA);
        const orderB = b.meta.order ?? (indexB === -1 ? 999 : indexB);
        if (orderA !== orderB) {
            return orderA - orderB;
        }
        return a.id.localeCompare(b.id);
    });
}
function resolveChannelSetupPlugins() {
    const registry = requireActivePluginRegistry();
    const registryPlugins = (registry.channelSetups ?? []).map((entry) => entry.plugin);
    // Before the registry has setup plugins, bundled setup plugins provide the
    // onboarding catalog so first-run setup can still render.
    const sorted = sortChannelSetupPlugins(registryPlugins.length > 0 ? registryPlugins : listBundledChannelSetupPlugins());
    const byId = new Map();
    for (const plugin of sorted) {
        byId.set(plugin.id, plugin);
    }
    return {
        sorted,
        byId,
    };
}
/**
 * Lists setup-capable channel plugins, falling back to bundled setup metadata.
 */
export function listChannelSetupPlugins() {
    return resolveChannelSetupPlugins().sorted.slice();
}
/**
 * Lists setup plugins from the active channel registry only.
 */
export function listActiveChannelSetupPlugins() {
    const registry = getActivePluginChannelRegistry();
    return sortChannelSetupPlugins((registry?.channelSetups ?? []).map((entry) => entry.plugin));
}
/**
 * Returns one setup-capable channel plugin by id.
 */
export function getChannelSetupPlugin(id) {
    const resolvedId = normalizeOptionalString(id) ?? "";
    if (!resolvedId) {
        return undefined;
    }
    return resolveChannelSetupPlugins().byId.get(resolvedId);
}
