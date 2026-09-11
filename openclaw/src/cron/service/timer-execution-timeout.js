import { loadSessionEntryReadOnly } from "../../config/sessions/session-accessor.js";
import { normalizeAgentId, resolveAgentIdFromSessionKey } from "../../routing/session-key.js";
import { deliveryContextFromSession } from "../../utils/delivery-context.shared.js";
export const MAX_CRON_TIMER_DELAY_MS = 60000;
export const HEARTBEAT_SKIP_DISABLED = "disabled";
/**
 * Minimum gap between consecutive fires of the same cron job.  This is a
 * safety net that prevents spin-loops when `computeJobNextRunAtMs` returns
 * a value within the same second as the just-completed run.  The guard
 * is intentionally generous (2 s) so it never masks a legitimate schedule
 * but always breaks an infinite re-trigger cycle.  (See #17821)
 */
export const MIN_REFIRE_GAP_MS = 2000;
export const DEFAULT_MISSED_JOB_STAGGER_MS = 5000;
export const DEFAULT_MAX_MISSED_JOBS_PER_RESTART = 5;
export const DEFAULT_STARTUP_DEFERRED_MISSED_AGENT_JOB_DELAY_MS = 2 * 60000;
/** Payloads that execute outside the main session own cancellable task-run state. */
export function runsDetachedFromMainSession(job) {
    return (job.sessionTarget !== "main" ||
        job.payload.kind === "script" ||
        job.payload.kind === "skillCollectionReview");
}
export function resolveMainSessionCronDeliveryContext(state, job) {
    const targetSessionKey = job.sessionKey?.trim();
    if (!targetSessionKey) {
        return undefined;
    }
    const explicitAgentId = job.agentId?.trim();
    const agentId = normalizeAgentId(explicitAgentId ||
        resolveAgentIdFromSessionKey(targetSessionKey, state.deps.resolveDefaultAgentId?.() ?? state.deps.defaultAgentId));
    const storePath = state.deps.resolveSessionStorePath?.(agentId) ?? state.deps.sessionStorePath;
    if (!storePath) {
        return undefined;
    }
    try {
        const sessionEntry = loadSessionEntryReadOnly({
            agentId,
            sessionKey: targetSessionKey,
            storePath,
        });
        return deliveryContextFromSession(sessionEntry);
    }
    catch {
        return undefined;
    }
}
