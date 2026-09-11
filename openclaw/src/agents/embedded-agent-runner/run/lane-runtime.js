import { addTimerTimeoutGraceMs, MAX_TIMER_TIMEOUT_MS, } from "@openclaw/normalization-core/number-coercion";
import { isMainSessionRestartRecoveryInputProvenance } from "../../../sessions/input-provenance.js";
import { DEFAULT_AGENT_TIMEOUT_MS } from "../../timeout.js";
export const EMBEDDED_RUN_LANE_TIMEOUT_GRACE_MS = 30000;
export const EMBEDDED_RUN_LANE_HEARTBEAT_MS = EMBEDDED_RUN_LANE_TIMEOUT_GRACE_MS / 2;
export function shouldNoteLaneWait(snapshot) {
    return (snapshot.queuedCount > 0 ||
        snapshot.activeCount >= snapshot.maxConcurrent ||
        snapshot.blockedBy != null);
}
export async function withEmbeddedRunLaneProgressHeartbeat(noteLaneTaskProgress, fn) {
    noteLaneTaskProgress();
    const progressInterval = setInterval(noteLaneTaskProgress, EMBEDDED_RUN_LANE_HEARTBEAT_MS);
    progressInterval.unref?.();
    try {
        return await fn();
    }
    finally {
        clearInterval(progressInterval);
        noteLaneTaskProgress();
    }
}
export function resolveEmbeddedRunLaneTimeoutMs(timeoutMs) {
    const defaultLaneTimeoutMs = DEFAULT_AGENT_TIMEOUT_MS + EMBEDDED_RUN_LANE_TIMEOUT_GRACE_MS;
    // "No timeout" resolves to the timer-safe MAX_TIMER sentinel upstream.
    // Lane ownership still caps at the default agent deadline in that case.
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs >= MAX_TIMER_TIMEOUT_MS) {
        return defaultLaneTimeoutMs;
    }
    return (addTimerTimeoutGraceMs(Math.floor(timeoutMs), EMBEDDED_RUN_LANE_TIMEOUT_GRACE_MS) ??
        defaultLaneTimeoutMs);
}
export function withEmbeddedRunLaneTimeout(opts, laneTaskTimeoutMs) {
    if (opts?.taskTimeoutMs !== undefined) {
        return opts;
    }
    return { ...opts, taskTimeoutMs: laneTaskTimeoutMs };
}
export function resolveEmbeddedRunSessionQueuePriority(trigger, inputProvenance) {
    if (isMainSessionRestartRecoveryInputProvenance(inputProvenance)) {
        return "background";
    }
    switch (trigger) {
        case "user":
        case "manual":
            return "foreground";
        case "cron":
        case "heartbeat":
        case "memory":
        case "overflow":
            return "background";
        default:
            return "normal";
    }
}
