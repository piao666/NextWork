import { normalizeToolPolicyName } from "../agents/tool-policy.js";
const RUNTIME_PLUGIN_TOOL_GRANT_PREFIX = "__openclaw_runtime_plugin_tool_grant__";
function runtimePluginToolGrantKey(pluginId, toolName) {
    return `${RUNTIME_PLUGIN_TOOL_GRANT_PREFIX}:${pluginId.trim().toLowerCase()}:${normalizeToolPolicyName(toolName)}`;
}
export function appendRuntimePluginToolGrant(allowlist, grant) {
    return grant
        ? [
            ...allowlist,
            ...grant.toolNames.map((toolName) => runtimePluginToolGrantKey(grant.pluginId, toolName)),
        ]
        : allowlist;
}
export function isPluginToolAllowed(allowlist, pluginId, toolName) {
    const normalizedToolName = normalizeToolPolicyName(toolName);
    return (allowlist.has(normalizedToolName) ||
        allowlist.has(runtimePluginToolGrantKey(pluginId, normalizedToolName)));
}
