export function createRunRetryBudget(maxAttempts) {
    return { attemptsDispatched: 0, attemptsCounted: 0, maxAttempts };
}
export function isRunRetryBudgetExhausted(budget) {
    return budget.attemptsCounted >= budget.maxAttempts;
}
export function beginRunAttempt(budget) {
    budget.attemptsDispatched += 1;
    budget.attemptsCounted += 1;
}
export function resolveRunRetryKind(params) {
    return params.retryingFromTranscript &&
        params.preflightRecovery.route === "truncate_tool_results_only" &&
        params.preflightRecovery.truncatedCount === 0 &&
        params.toolMetas.some((tool) => tool.isError !== true)
        ? "progress_continuation"
        : "recovery";
}
export function recordRunRetry(budget, kind) {
    if (kind === "progress_continuation") {
        budget.attemptsCounted = Math.max(0, budget.attemptsCounted - 1);
    }
}
