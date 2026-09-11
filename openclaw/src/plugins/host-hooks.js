export { isPluginJsonValue } from "./host-hook-json.js";
export function normalizePluginHostHookId(value) {
    return (value ?? "").trim();
}
function normalizeQueuedInjectionText(entry, placement) {
    const candidate = entry;
    if (candidate.placement !== placement || typeof candidate.text !== "string") {
        return undefined;
    }
    const text = candidate.text.trim();
    return text || undefined;
}
export function buildPluginAgentTurnPrepareContext(params) {
    const prepend = params.queuedInjections
        .map((entry) => normalizeQueuedInjectionText(entry, "prepend_context"))
        .filter(Boolean);
    const append = params.queuedInjections
        .map((entry) => normalizeQueuedInjectionText(entry, "append_context"))
        .filter(Boolean);
    return {
        ...(prepend.length > 0 ? { prependContext: prepend.join("\n\n") } : {}),
        ...(append.length > 0 ? { appendContext: append.join("\n\n") } : {}),
    };
}
