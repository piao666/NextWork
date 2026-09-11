import { parseDateFirstTimestampMs } from "@openclaw/normalization-core/number-coercion";
import { isHeartbeatLifecycleRunKind, } from "../../bootstrap-mode.js";
import { hasNonzeroUsage, normalizeUsage } from "../../usage.js";
/**
 * Resolves bootstrap/context files for this attempt and reports whether the
 * caller should persist a completed bootstrap marker. Continuation-skip mode
 * intentionally suppresses reinjection after a full bootstrap turn has already
 * been recorded for the session.
 */
export async function resolveAttemptBootstrapContext(params) {
    const isHeartbeatLifecycleRun = isHeartbeatLifecycleRunKind(params.bootstrapContextRunKind);
    const isContinuationTurn = params.bootstrapMode !== "full" &&
        params.contextInjectionMode === "continuation-skip" &&
        !isHeartbeatLifecycleRun &&
        (await params.hasCompletedBootstrapTurn());
    // Continuation-skip and explicit never both produce an empty injection set,
    // but only a clean full bootstrap later records a durable completion marker.
    const shouldSkipBootstrapInjection = params.contextInjectionMode === "never" || isContinuationTurn;
    const shouldRecordCompletedBootstrapTurn = !shouldSkipBootstrapInjection &&
        params.bootstrapContextMode !== "lightweight" &&
        !isHeartbeatLifecycleRun &&
        params.bootstrapMode === "full";
    const context = shouldSkipBootstrapInjection
        ? { bootstrapFiles: [], contextFiles: [] }
        : await params.resolveBootstrapContextForRun();
    return {
        ...context,
        isContinuationTurn,
        shouldRecordCompletedBootstrapTurn,
    };
}
/**
 * Builds the compact prompt-cache metadata stored on an attempt result. Empty
 * inputs return undefined so callers do not serialize meaningless cache fields.
 */
export function buildContextEnginePromptCacheInfo(params) {
    const promptCache = {};
    if (params.retention) {
        promptCache.retention = params.retention;
    }
    if (params.lastCallUsage) {
        promptCache.lastCallUsage = { ...params.lastCallUsage };
    }
    if (params.observation) {
        // Copy only the stable, serializable observation fields into attempt
        // results; runtime-only diagnostic objects stay out of persisted metadata.
        promptCache.observation = {
            broke: params.observation.broke,
            ...(typeof params.observation.previousCacheRead === "number"
                ? { previousCacheRead: params.observation.previousCacheRead }
                : {}),
            ...(typeof params.observation.cacheRead === "number"
                ? { cacheRead: params.observation.cacheRead }
                : {}),
            ...(params.observation.changes && params.observation.changes.length > 0
                ? {
                    changes: params.observation.changes.map((change) => ({
                        code: change.code,
                        detail: change.detail,
                    })),
                }
                : {}),
        };
    }
    if (typeof params.lastCacheTouchAt === "number" && Number.isFinite(params.lastCacheTouchAt)) {
        promptCache.lastCacheTouchAt = params.lastCacheTouchAt;
    }
    return Object.keys(promptCache).length > 0 ? promptCache : undefined;
}
/**
 * Finds the assistant message produced by the current attempt, ignoring
 * historical messages that were present before prompt submission.
 */
export function findCurrentAttemptAssistantMessage(params) {
    return params.messagesSnapshot
        .slice(Math.max(0, params.prePromptMessageCount))
        .toReversed()
        .find((message) => message.role === "assistant");
}
/** Finds the newest usable per-call usage without letting a zero-usage abort erase it. */
function findLatestCurrentAttemptUsageSnapshot(params) {
    for (const message of params.messagesSnapshot
        .slice(Math.max(0, params.prePromptMessageCount))
        .toReversed()) {
        if (message.role !== "assistant") {
            continue;
        }
        const usage = normalizeUsage(message.usage);
        if (hasNonzeroUsage(usage)) {
            return { assistant: message, usage };
        }
    }
    return undefined;
}
/** Prevents transcript fallback from crossing a compaction-owned context boundary. */
export function findLatestUncompactedAttemptUsageSnapshot(params) {
    if (params.compactionOccurred) {
        return undefined;
    }
    return findLatestCurrentAttemptUsageSnapshot(params);
}
function parsePromptCacheTouchTimestamp(value) {
    return parseDateFirstTimestampMs(value) ?? null;
}
/**
 * Resolves the effective prompt-cache touch timestamp for the current assistant
 * turn. Cache-read/write usage is required before an assistant timestamp can
 * advance the touch time; otherwise the previous touch is carried forward.
 */
export function resolvePromptCacheTouchTimestamp(params) {
    const hasCacheUsage = typeof params.lastCallUsage?.cacheRead === "number" ||
        typeof params.lastCallUsage?.cacheWrite === "number";
    if (!hasCacheUsage) {
        return params.fallbackLastCacheTouchAt ?? null;
    }
    return (parsePromptCacheTouchTimestamp(params.assistantTimestamp) ??
        params.fallbackLastCacheTouchAt ??
        null);
}
/**
 * Derives prompt-cache metadata from the loop transcript snapshot after a model
 * attempt finishes. It combines the current attempt assistant usage with the
 * carried-forward touch timestamp from earlier attempts.
 */
export function buildLoopPromptCacheInfo(params) {
    const latestUsageSnapshot = findLatestCurrentAttemptUsageSnapshot({
        messagesSnapshot: params.messagesSnapshot,
        prePromptMessageCount: params.prePromptMessageCount,
    });
    const lastCallUsage = latestUsageSnapshot?.usage;
    return buildContextEnginePromptCacheInfo({
        retention: params.retention,
        lastCallUsage,
        lastCacheTouchAt: resolvePromptCacheTouchTimestamp({
            lastCallUsage,
            assistantTimestamp: latestUsageSnapshot?.assistant.timestamp,
            fallbackLastCacheTouchAt: params.fallbackLastCacheTouchAt,
        }),
    });
}
