const DEFAULT_MODEL_CONTEXT_TOKENS = 8192;
const MODEL_CONTEXT_PROJECTION_SHARE = 0.35;
const MIN_PROJECTION_CHARS = 256;
const PROJECTION_CAPS = {
    collectionHistoryChars: 8000,
    historyTranscriptChars: 80000,
};
function positiveInteger(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0
        ? Math.floor(value)
        : undefined;
}
export function resolveSkillWorkshopModelContextTokens(model) {
    const contextTokens = positiveInteger(model?.contextTokens);
    const contextWindow = positiveInteger(model?.contextWindow);
    if (contextTokens === undefined) {
        return contextWindow;
    }
    return contextWindow === undefined ? contextTokens : Math.min(contextTokens, contextWindow);
}
export function resolveSkillWorkshopProjectionBudgets(contextTokens) {
    const effectiveContextTokens = positiveInteger(contextTokens) ?? DEFAULT_MODEL_CONTEXT_TOKENS;
    const contextChars = Math.max(MIN_PROJECTION_CHARS, Math.floor(effectiveContextTokens * MODEL_CONTEXT_PROJECTION_SHARE));
    return {
        artifactChars: contextChars,
        collectionHistoryChars: Math.min(contextChars, PROJECTION_CAPS.collectionHistoryChars),
        historyTranscriptChars: Math.min(contextChars, PROJECTION_CAPS.historyTranscriptChars),
    };
}
