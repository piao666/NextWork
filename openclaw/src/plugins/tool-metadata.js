import { normalizeToolPolicyName } from "../agents/tool-policy-shared.js";
const pluginToolMeta = new WeakMap();
/** Attaches plugin ownership metadata to a concrete agent tool instance. */
export function setPluginToolMeta(tool, meta) {
    pluginToolMeta.set(tool, meta);
}
/** Reads plugin ownership metadata for a concrete agent tool instance. */
export function getPluginToolMeta(tool) {
    return pluginToolMeta.get(tool);
}
/** Copies plugin ownership metadata when wrappers replace a tool object. */
export function copyPluginToolMeta(source, target) {
    const meta = pluginToolMeta.get(source);
    if (meta) {
        pluginToolMeta.set(target, meta);
    }
}
/** Builds a collision-proof key for plugin-owned tool metadata lookups. */
export function buildPluginToolMetadataKey(pluginId, toolName) {
    return JSON.stringify([pluginId, toolName]);
}
/** Binds a side-effect declaration to the concrete plugin tool that owns it. */
export function getPluginToolSideEffectOwnerKey(tool) {
    const meta = getPluginToolMeta(tool);
    const toolName = normalizeToolPolicyName(tool.name);
    return meta?.sideEffecting && toolName
        ? buildPluginToolMetadataKey(meta.pluginId, toolName)
        : undefined;
}
