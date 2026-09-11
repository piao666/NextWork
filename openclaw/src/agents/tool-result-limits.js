/** Automatic live tool-result caps derived from the effective model context. */
import { estimateToolResultTextChars } from "./embedded-agent-runner/tool-result-text-budget.js";
const MAX_TOOL_RESULT_CONTEXT_SHARE = 0.3;
export const DEFAULT_MAX_LIVE_TOOL_RESULT_CHARS = 16000;
const LARGE_CONTEXT_MAX_LIVE_TOOL_RESULT_CHARS = 32000;
const XL_CONTEXT_MAX_LIVE_TOOL_RESULT_CHARS = 64000;
const LARGE_CONTEXT_TOOL_RESULT_TOKENS = 100000;
const XL_CONTEXT_TOOL_RESULT_TOKENS = 200000;
export function resolveAutoLiveToolResultMaxChars(contextWindowTokens) {
    if (!Number.isFinite(contextWindowTokens)) {
        return DEFAULT_MAX_LIVE_TOOL_RESULT_CHARS;
    }
    const tokens = Math.floor(contextWindowTokens);
    if (tokens >= XL_CONTEXT_TOOL_RESULT_TOKENS) {
        return XL_CONTEXT_MAX_LIVE_TOOL_RESULT_CHARS;
    }
    if (tokens >= LARGE_CONTEXT_TOOL_RESULT_TOKENS) {
        return LARGE_CONTEXT_MAX_LIVE_TOOL_RESULT_CHARS;
    }
    return DEFAULT_MAX_LIVE_TOOL_RESULT_CHARS;
}
export function calculateMaxToolResultCharsWithCap(contextWindowTokens, hardCapChars) {
    const maxTokens = Math.floor(contextWindowTokens * MAX_TOOL_RESULT_CONTEXT_SHARE);
    const maxChars = maxTokens * 4;
    return Math.min(maxChars, Math.max(1, hardCapChars));
}
export function resolveLiveToolResultMaxChars(params) {
    return calculateMaxToolResultCharsWithCap(params.contextWindowTokens, resolveAutoLiveToolResultMaxChars(params.contextWindowTokens));
}
export function resolveToolResultContextMaxChars(contextWindowTokens) {
    return Math.max(1024, Math.floor(Math.max(1, Math.floor(contextWindowTokens)) * 2 * 0.5));
}
export function resolveToolResultBudget(contextWindowTokens) {
    if (contextWindowTokens === undefined ||
        !Number.isFinite(contextWindowTokens) ||
        contextWindowTokens <= 0) {
        return undefined;
    }
    return {
        maxChars: resolveLiveToolResultMaxChars({ contextWindowTokens }),
        maxContextChars: resolveToolResultContextMaxChars(contextWindowTokens),
    };
}
export function toolResultFitsBudget(text, budget) {
    return (budget === undefined ||
        (estimateToolResultTextChars(text) <= budget.maxChars &&
            estimateToolResultTextChars(text, { minimumRawWeight: 2 }) <= budget.maxContextChars));
}
