const HOST_RESTRICTED_CONVERSATION_READ_TOOLS = new Set(["feishu:feishu_chat"]);
function normalizeContractName(value) {
    return value.trim().toLowerCase();
}
export function isHostRestrictedConversationReadTool(params) {
    return HOST_RESTRICTED_CONVERSATION_READ_TOOLS.has(`${normalizeContractName(params.pluginId)}:${normalizeContractName(params.toolName)}`);
}
export function registrationIncludesHostRestrictedConversationReadTool(entry) {
    return [...entry.names, ...(entry.declaredNames ?? [])].some((toolName) => isHostRestrictedConversationReadTool({ pluginId: entry.pluginId, toolName }));
}
export function isBundledConversationReadToolRegistration(params) {
    return params.entry.origin === "bundled" && params.manifestPlugin?.origin === "bundled";
}
