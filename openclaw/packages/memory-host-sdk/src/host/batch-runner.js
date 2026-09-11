// Memory Host SDK module implements batch runner behavior.
import { resolveSafeTimeoutDelayMs } from "../../../gateway-client/src/timeouts.js";
import { splitBatchRequestsByLimits } from "./batch-utils.js";
import { runMemoryHostTasksWithConcurrency } from "./internal.js";
/** Clamp polling to both configured poll interval and total timeout budget. */
function resolveEmbeddingBatchPollIntervalMs(params) {
    const safePollIntervalMs = resolveSafeTimeoutDelayMs(params.pollIntervalMs);
    const safeTimeoutMs = typeof params.timeoutMs === "number" &&
        Number.isFinite(params.timeoutMs) &&
        params.timeoutMs > 0
        ? resolveSafeTimeoutDelayMs(params.timeoutMs)
        : safePollIntervalMs;
    return Math.min(safePollIntervalMs, safeTimeoutMs);
}
/** Run request groups with bounded concurrency and return embeddings by custom id. */
export async function runEmbeddingBatchGroups(params) {
    if (params.requests.length === 0) {
        return new Map();
    }
    const groups = splitBatchRequestsByLimits(params.requests, {
        maxRequests: params.maxRequests,
        maxJsonlBytes: params.maxJsonlBytes,
    });
    const byCustomId = new Map();
    const pollIntervalMs = resolveEmbeddingBatchPollIntervalMs(params);
    const runGroup = async (group, groupIndex, depth = 0) => {
        try {
            await params.runGroup({
                group,
                groupIndex,
                groups: groups.length,
                byCustomId,
                pollIntervalMs,
                timeoutMs: params.timeoutMs,
            });
        }
        catch (error) {
            if (group.length <= 1 || !params.shouldSplitGroupOnError?.(error, group)) {
                throw error;
            }
            const splitAt = Math.ceil(group.length / 2);
            const parts = [group.slice(0, splitAt), group.slice(splitAt)].filter((part) => part.length > 0);
            params.onSplitGroup?.({
                error,
                group,
                parts,
                groupIndex,
                groups: groups.length,
                depth,
            });
            for (const part of parts) {
                await runGroup(part, groupIndex, depth + 1);
            }
        }
    };
    const tasks = groups.map((group, groupIndex) => async () => {
        await runGroup(group, groupIndex);
    });
    params.debug?.(params.debugLabel, {
        requests: params.requests.length,
        groups: groups.length,
        maxRequests: params.maxRequests,
        maxJsonlBytes: params.maxJsonlBytes,
        wait: params.wait,
        concurrency: params.concurrency,
        pollIntervalMs,
        timeoutMs: params.timeoutMs,
    });
    await runMemoryHostTasksWithConcurrency(tasks, params.concurrency);
    return byCustomId;
}
/** Build normalized batch-group options for provider-specific runners. */
export function buildEmbeddingBatchGroupOptions(params, options) {
    const pollIntervalMs = resolveEmbeddingBatchPollIntervalMs(params);
    return {
        requests: params.requests,
        maxRequests: options.maxRequests,
        maxJsonlBytes: options.maxJsonlBytes,
        wait: params.wait,
        pollIntervalMs,
        timeoutMs: params.timeoutMs,
        concurrency: params.concurrency,
        debug: params.debug,
        debugLabel: options.debugLabel,
    };
}
