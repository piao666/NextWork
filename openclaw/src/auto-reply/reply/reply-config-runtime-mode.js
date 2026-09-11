// Reply completeness is process-local metadata. Keep it off config objects so
// frozen runtime snapshots and identity-keyed caches remain valid.
const replyConfigRuntimeModes = new WeakMap();
export function markReplyConfigRuntimeMode(config, runtimeMode) {
    replyConfigRuntimeModes.set(config, runtimeMode);
    return config;
}
export function isCompleteReplyConfig(config) {
    return Boolean(config && typeof config === "object" && replyConfigRuntimeModes.has(config));
}
export function usesFullReplyRuntime(config) {
    if (!config || typeof config !== "object") {
        return false;
    }
    const mode = replyConfigRuntimeModes.get(config);
    return mode === "full";
}
