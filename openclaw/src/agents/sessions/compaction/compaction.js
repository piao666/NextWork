import { calculateContextTokens, compact as compactCore, DEFAULT_COMPACTION_SETTINGS, estimateContextTokens, estimateTokens, findCutPoint, findTurnStartIndex, generateSummary as generateSummaryCore, getLastAssistantUsage, prepareCompaction as prepareCompactionCore, serializeConversation, shouldCompact, } from "../../runtime/index.js";
import { createCompactionRuntime } from "./runtime.js";
export { calculateContextTokens, DEFAULT_COMPACTION_SETTINGS, estimateContextTokens, estimateTokens, findCutPoint, findTurnStartIndex, getLastAssistantUsage, serializeConversation, shouldCompact, };
/** Converts agent-core Result values back to the legacy session compaction API shape. */
function unwrapCompactionResult(result) {
    if (result.ok) {
        return result.value;
    }
    throw result.error;
}
/** Prepares session entries for compaction using the shared agent-core planner. */
export function prepareCompaction(pathEntries, settings) {
    return unwrapCompactionResult(prepareCompactionCore(pathEntries, settings));
}
/** Generates a compaction summary through the shared agent-core runtime. */
export async function generateSummary(currentMessages, model, reserveTokens, apiKey, headers, signal, customInstructions, previousSummary, thinkingLevel, streamFn, usageSink) {
    return unwrapCompactionResult(await generateSummaryCore(currentMessages, model, reserveTokens, apiKey, headers, signal, customInstructions, previousSummary, thinkingLevel, streamFn, createCompactionRuntime(usageSink)));
}
/** Runs full compaction through agent-core and returns the compacted conversation result. */
export async function compact(preparation, model, apiKey, headers, customInstructions, signal, thinkingLevel, streamFn, usageSink) {
    return unwrapCompactionResult(await compactCore(preparation, model, apiKey, headers, customInstructions, signal, thinkingLevel, streamFn, createCompactionRuntime(usageSink)));
}
