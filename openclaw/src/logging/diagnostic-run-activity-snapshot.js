import { resolveArgumentChurnProgress, } from "./diagnostic-argument-churn-activity.js";
import { resolveRepeatedRequestNoProgressAgeMs, } from "./diagnostic-repeated-request-activity.js";
export function buildDiagnosticSessionActivitySnapshot(activity, now) {
    let activeCoreModelCallCount = 0;
    let activeModelCallRequestTimeoutMs;
    for (const calls of activity.activeCoreModelCalls.values()) {
        activeCoreModelCallCount += calls.size;
        for (const call of calls.values()) {
            if (call.requestTimeoutMs !== undefined &&
                (activeModelCallRequestTimeoutMs === undefined ||
                    call.requestTimeoutMs > activeModelCallRequestTimeoutMs)) {
                activeModelCallRequestTimeoutMs = call.requestTimeoutMs;
            }
        }
    }
    const activeWorkKind = activity.activeTools.size > 0
        ? "tool_call"
        : activity.activeModelCalls.size > 0 || activeCoreModelCallCount > 0
            ? "model_call"
            : activity.activeEmbeddedRuns.size > 0
                ? "embedded_run"
                : undefined;
    let activeTool;
    for (const tool of activity.activeTools.values()) {
        if (!activeTool || tool.startedAt < activeTool.startedAt) {
            activeTool = tool;
        }
    }
    const churnProgress = resolveArgumentChurnProgress(activity, activity.activeEmbeddedRuns.values(), now);
    return {
        activeWorkKind,
        ...(activity.activeEmbeddedRuns.size > 0 ? { hasActiveEmbeddedRun: true } : {}),
        activeToolName: activeTool?.toolName,
        activeToolCallId: activeTool?.toolCallId,
        activeToolAgeMs: activeTool ? Math.max(0, now - activeTool.startedAt) : undefined,
        activeToolDeadlineAtMs: activeTool?.deadlineAtMs,
        lastProgressAgeMs: Math.max(0, now - churnProgress.lastProgressAt),
        lastProgressReason: churnProgress.lastProgressReason,
        repeatedRequestNoProgressAgeMs: resolveRepeatedRequestNoProgressAgeMs(activity, activity.activeEmbeddedRuns.values(), now),
        activeModelCallRequestTimeoutMs,
    };
}
// Quiet-but-alive tools are normal agent behavior; the CLI byte watchdog kills
// truly silent children within its own deadline. This floor bounds every
// staleness consumer (diagnostic recovery aborts, reply-run stale takeover,
// steer gates): lowering it reopens #88870, removing it reopens #96168.
export const BLOCKED_TOOL_CALL_ABORT_FLOOR_MS = 15 * 60000;
// Default quiet-run reclaim window for steer/takeover. Evidence clocks stay local.
export const RUN_STALE_TAKEOVER_MS = 10 * 60000;
// Quiet-but-alive tool phases get the blocked-tool floor so a human message
// cannot reclaim a healthy long tool that stuck recovery would not touch yet.
export function resolveRunStaleThresholdMs(activity, evidenceAgeMs = activity.lastProgressAgeMs ?? 0) {
    if (activity.activeToolDeadlineAtMs !== undefined) {
        // Use the same age the caller compares: subtracting it leaves only the
        // absolute deadline, even when reply activity and tool progress differ.
        return Math.max(0, evidenceAgeMs + activity.activeToolDeadlineAtMs - Date.now());
    }
    return activity.activeWorkKind === "tool_call"
        ? Math.max(RUN_STALE_TAKEOVER_MS, BLOCKED_TOOL_CALL_ABORT_FLOOR_MS)
        : RUN_STALE_TAKEOVER_MS;
}
