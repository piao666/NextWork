export function normalizeConversationReadInvocationOrigin(value) {
    return value === "direct-operator" ? "direct-operator" : "delegated";
}
