/**
 * Helpers for capturing the latest subagent completion reply after a run ends.
 *
 * Completion output can lag behind lifecycle state, so callers can retry briefly
 * before sending an empty or stale announcement.
 */
/** Reads subagent output repeatedly until non-empty text appears or the bounded wait expires. */
export async function readLatestSubagentOutputWithRetryUsing(params) {
    const maxWaitMs = Math.max(0, Math.min(params.maxWaitMs, 15000));
    if (!(maxWaitMs > 0)) {
        return undefined;
    }
    const deadlineAt = performance.now() + maxWaitMs;
    for (;;) {
        const result = await params.readSubagentOutput(params.sessionKey, params.outcome);
        if (result?.trim()) {
            return result;
        }
        const remainingMs = deadlineAt - performance.now();
        if (remainingMs <= 0) {
            return result;
        }
        const sleepMs = Math.min(params.retryIntervalMs, remainingMs);
        // Use real timers here; tests provide fake timers around this small retry loop.
        await new Promise((resolve) => {
            setTimeout(resolve, sleepMs);
        });
    }
}
/** Captures immediate output first, then optionally waits for a delayed completion reply. */
export async function captureSubagentCompletionReplyUsing(params) {
    const immediate = await params.readSubagentOutput(params.sessionKey);
    if (immediate?.trim()) {
        return immediate;
    }
    if (params.waitForReply === false) {
        return undefined;
    }
    return await readLatestSubagentOutputWithRetryUsing({
        sessionKey: params.sessionKey,
        maxWaitMs: params.maxWaitMs,
        retryIntervalMs: params.retryIntervalMs,
        readSubagentOutput: params.readSubagentOutput,
    });
}
