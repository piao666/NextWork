export function normalizeContextTokenBudget(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0
        ? Math.floor(value)
        : undefined;
}
/** Converts logical product modes into provider-facing effort values. */
export function mapThinkingLevelForProvider(level) {
    return level === "ultra" ? "max" : level;
}
export function mapThinkingLevel(level) {
    // agent runtime supports elevated levels; OpenClaw enables them for specific models.
    const providerLevel = mapThinkingLevelForProvider(level);
    if (!providerLevel) {
        return "off";
    }
    // Runtime streams do not expose a distinct adaptive level. Preserve the
    // provider-owned adaptive default by using Claude's documented high effort.
    if (providerLevel === "adaptive") {
        return "high";
    }
    return providerLevel;
}
