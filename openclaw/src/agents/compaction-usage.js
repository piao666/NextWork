import { parseDateFirstTimestampMs } from "@openclaw/normalization-core/number-coercion";
import { makeZeroUsageSnapshot } from "./usage.js";
function parseCompactionUsageTimestamp(value) {
    return parseDateFirstTimestampMs(value) ?? null;
}
export function stripStaleAssistantUsageBeforeLatestCompaction(messages, options = {}) {
    const latestCompactionSummaryIndex = messages.findLastIndex((entry) => entry?.role === "compactionSummary");
    const hasCompactionSummary = latestCompactionSummaryIndex !== -1;
    if (!hasCompactionSummary && options.whenMissingCompactionSummary !== "zeroAssistantUsage") {
        return messages;
    }
    const latestCompactionTimestamp = parseCompactionUsageTimestamp(messages[latestCompactionSummaryIndex]?.timestamp);
    let out = messages;
    for (let i = 0; i < messages.length; i += 1) {
        const candidate = messages[i];
        if (candidate?.role !== "assistant" ||
            !candidate.usage ||
            typeof candidate.usage !== "object") {
            continue;
        }
        const messageTimestamp = parseCompactionUsageTimestamp(candidate.timestamp);
        const stale = !hasCompactionSummary ||
            (latestCompactionTimestamp !== null && messageTimestamp !== null
                ? messageTimestamp <= latestCompactionTimestamp
                : i < latestCompactionSummaryIndex);
        if (!stale) {
            continue;
        }
        // Session runtime expects assistant usage to stay structurally valid during
        // accounting. Keep stale snapshots present, but zeroed after compaction.
        if (out === messages && !options.mutate) {
            out = [...messages];
        }
        out[i] = { ...candidate, usage: makeZeroUsageSnapshot() };
    }
    return out;
}
