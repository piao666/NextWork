/**
 * Accumulates and normalizes per-call token usage across embedded runs.
 */
import { hasNonzeroUsage } from "../usage.js";
export const createUsageAccumulator = () => ({
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoningTokens: 0,
    total: 0,
    assistantTurns: 0,
});
export const mergeUsageIntoAccumulator = (target, usage) => {
    if (!hasNonzeroUsage(usage)) {
        return;
    }
    const callTotal = usage.total ??
        (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
    target.input += usage.input ?? 0;
    target.output += usage.output ?? 0;
    target.cacheRead += usage.cacheRead ?? 0;
    target.cacheWrite += usage.cacheWrite ?? 0;
    target.reasoningTokens += usage.reasoningTokens ?? 0;
    target.total += callTotal;
};
/**
 * Folds one attempt's run stats into the accumulator. Attempt cleanup clears
 * the per-attempt tool-search catalog, so retries would otherwise discard
 * earlier bridge counts and undercount the documented cumulative run totals.
 */
export const mergeAttemptRunStatsIntoAccumulator = (target, attempt) => {
    target.assistantTurns += attempt.assistantTurns ?? 0;
    if (!attempt.bridgeCalls) {
        return;
    }
    const bridgeCalls = target.bridgeCalls ?? { search: 0, describe: 0, call: 0 };
    bridgeCalls.search += attempt.bridgeCalls.search;
    bridgeCalls.describe += attempt.bridgeCalls.describe;
    bridgeCalls.call += attempt.bridgeCalls.call;
    target.bridgeCalls = bridgeCalls;
};
export const toNormalizedUsage = (usage) => {
    const hasUsage = usage.input > 0 ||
        usage.output > 0 ||
        usage.cacheRead > 0 ||
        usage.cacheWrite > 0 ||
        usage.reasoningTokens > 0 ||
        usage.total > 0;
    if (!hasUsage) {
        return undefined;
    }
    return {
        input: usage.input || undefined,
        output: usage.output || undefined,
        cacheRead: usage.cacheRead || undefined,
        cacheWrite: usage.cacheWrite || undefined,
        ...(usage.reasoningTokens > 0 ? { reasoningTokens: usage.reasoningTokens } : {}),
        total: usage.total || undefined,
    };
};
