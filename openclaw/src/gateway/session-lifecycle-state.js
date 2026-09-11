// Gateway session lifecycle state projection.
// Converts agent run lifecycle events into session row/store status updates.
import { normalizeOptionalString as normalizeLifecycleRunId } from "@openclaw/normalization-core/string-coerce";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { isAgentLifecycleYieldedWaiting } from "../agents/agent-lifecycle-parent-state.js";
import { buildAgentRunTerminalOutcomeFromLifecycleEvent, classifyAgentRunTerminalOutcome, } from "../agents/agent-run-terminal-outcome.js";
import { renderUserFacingText } from "../agents/embedded-agent-helpers/user-facing-text.js";
import { isMainSessionRecoveryLifecycleEvent, projectMainSessionRecoveryLifecycle, } from "../agents/main-session-recovery/main-session-recovery-lifecycle.js";
import { patchSessionEntryCore } from "../config/sessions/session-accessor.js";
import { getAgentEventLifecycleGeneration } from "../infra/agent-events.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { parseCronRunScopeSuffix } from "../sessions/session-key-utils.js";
import { loadSessionEntry } from "./session-utils.js";
const restartRecoveryLog = createSubsystemLogger("main-session-restart-recovery");
const SESSION_RUN_ERROR_MAX_CHARS = 160;
function isFiniteTimestamp(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
}
function resolveLifecyclePhase(event) {
    const phase = typeof event.data?.phase === "string" ? event.data.phase : "";
    return phase === "start" || phase === "end" || phase === "error" ? phase : null;
}
const SESSION_STATUS_BY_TERMINAL_CLASSIFICATION = {
    success: "done",
    timeout: "timeout",
    cancellation: "killed",
    failure: "failed",
};
function resolveTerminalOutcome(event) {
    const phase = resolveLifecyclePhase(event);
    return buildAgentRunTerminalOutcomeFromLifecycleEvent({
        phase: phase === "error" ? "error" : "end",
        data: event.data,
        endedAt: event.data?.endedAt ?? event.ts,
    });
}
function resolveSettledLifecycleTerminalOutcome(event) {
    const phase = resolveLifecyclePhase(event);
    if (phase !== "end" && phase !== "error") {
        return undefined;
    }
    const outcome = resolveTerminalOutcome(event);
    return isAgentLifecycleYieldedWaiting({
        phase,
        yielded: event.data?.yielded,
        livenessState: event.data?.livenessState,
        stopReason: outcome.stopReason,
        aborted: event.data?.aborted,
        status: event.data?.status,
        timeoutPhase: event.data?.timeoutPhase,
        error: event.data?.error,
    })
        ? undefined
        : outcome;
}
function resolveSessionRunError(outcome, status) {
    if ((status !== "failed" && status !== "timeout") || !outcome.error) {
        return undefined;
    }
    const sanitized = renderUserFacingText(outcome.error, { errorContext: true })
        .replace(/\s+/g, " ")
        .trim();
    return sanitized ? truncateUtf16Safe(sanitized, SESSION_RUN_ERROR_MAX_CHARS) : undefined;
}
function resolveLifecycleStartedAt(existingStartedAt, event) {
    if (isFiniteTimestamp(event.data?.startedAt)) {
        return event.data.startedAt;
    }
    if (isFiniteTimestamp(existingStartedAt)) {
        return existingStartedAt;
    }
    return isFiniteTimestamp(event.ts) ? event.ts : undefined;
}
function resolveLifecycleEndedAt(event) {
    if (isFiniteTimestamp(event.data?.endedAt)) {
        return event.data.endedAt;
    }
    return isFiniteTimestamp(event.ts) ? event.ts : undefined;
}
function resolveRuntimeMs(params) {
    const { startedAt, endedAt, existingRuntimeMs } = params;
    if (isFiniteTimestamp(startedAt) && isFiniteTimestamp(endedAt)) {
        return Math.max(0, endedAt - startedAt);
    }
    if (typeof existingRuntimeMs === "number" &&
        Number.isFinite(existingRuntimeMs) &&
        existingRuntimeMs >= 0) {
        return existingRuntimeMs;
    }
    return undefined;
}
export function deriveGatewaySessionLifecycleSnapshot(params) {
    const phase = resolveLifecyclePhase(params.event);
    if (!phase) {
        return {};
    }
    const existing = params.session ?? undefined;
    if (phase === "start") {
        // A start event clears terminal fields from the previous run so UI rows do
        // not show stale runtime/end state while the new run is active.
        const startedAt = resolveLifecycleStartedAt(existing?.startedAt, params.event);
        const updatedAt = startedAt ?? existing?.updatedAt;
        return {
            updatedAt,
            status: "running",
            lastRunError: undefined,
            startedAt,
            endedAt: undefined,
            runtimeMs: undefined,
            abortedLastRun: false,
        };
    }
    const startedAt = resolveLifecycleStartedAt(existing?.startedAt, params.event);
    const endedAt = resolveLifecycleEndedAt(params.event);
    const updatedAt = endedAt ?? existing?.updatedAt;
    const terminal = resolveSettledLifecycleTerminalOutcome(params.event);
    const status = terminal
        ? SESSION_STATUS_BY_TERMINAL_CLASSIFICATION[classifyAgentRunTerminalOutcome(terminal)]
        : "running";
    return {
        updatedAt,
        status,
        lastRunError: terminal ? resolveSessionRunError(terminal, status) : undefined,
        startedAt,
        endedAt,
        runtimeMs: resolveRuntimeMs({
            startedAt,
            endedAt,
            existingRuntimeMs: existing?.runtimeMs,
        }),
        abortedLastRun: status === "killed",
    };
}
function derivePersistedSessionLifecyclePatch(params) {
    const snapshot = deriveGatewaySessionLifecycleSnapshot({
        session: params.entry ?? undefined,
        event: params.event,
    });
    const snapshotPatch = {
        ...snapshot,
        updatedAt: typeof snapshot.updatedAt === "number" ? snapshot.updatedAt : undefined,
    };
    const projection = projectMainSessionRecoveryLifecycle({
        currentLifecycleGeneration: getAgentEventLifecycleGeneration(),
        entry: params.entry,
        event: params.event,
        snapshotPatch,
    });
    if (projection.action === "suppress") {
        return {};
    }
    const phase = resolveLifecyclePhase(params.event);
    const runId = normalizeLifecycleRunId(params.event.runId);
    const clientRunId = normalizeLifecycleRunId(params.event.clientRunId) ?? runId;
    // Run ownership follows the durable running projection. Terminal settlement
    // releases it; yielded parents retain it for their continuation lifecycle.
    return {
        ...projection.patch,
        ...(phase === "start"
            ? { lifecycleRunId: runId, lastRunId: undefined }
            : projection.patch.status && projection.patch.status !== "running"
                ? { lifecycleRunId: undefined, lastRunId: clientRunId }
                : {}),
    };
}
export function deriveGatewaySessionLifecycleProjectionPatch(params) {
    const { restartRecoveryRuns: _restartRecoveryRuns, lifecycleRunId: _lifecycleRunId, ...patch } = derivePersistedSessionLifecyclePatch(params);
    return patch;
}
export function isRestartRecoveryLifecycleEvent(params) {
    return isMainSessionRecoveryLifecycleEvent(params);
}
/**
 * Reject pre-reset runs and explicitly older runs sharing one session so late
 * lifecycle events cannot overwrite a newer run's authoritative state.
 */
export function isStaleLifecycleEventForSession(params) {
    if (params.owningSessionId &&
        params.currentSessionId &&
        params.owningSessionId !== params.currentSessionId) {
        return true;
    }
    const eventRunId = normalizeLifecycleRunId(params.eventRunId);
    const currentRunId = normalizeLifecycleRunId(params.currentRunId);
    // Matching ownership is stronger than producer timestamps. Missing or
    // different identities retain the legacy timestamp fence.
    if (eventRunId && currentRunId && eventRunId === currentRunId) {
        return false;
    }
    return (isFiniteTimestamp(params.eventStartedAt) &&
        isFiniteTimestamp(params.currentStartedAt) &&
        params.eventStartedAt < params.currentStartedAt);
}
function acceptsCronRunContinuationLifecycleEvent(params) {
    const marker = params.entry.cronRunContinuation;
    if (marker?.phase === "running") {
        return true;
    }
    const runId = params.event.runId?.trim();
    return Boolean(marker?.phase === "continuing" && runId && marker.ownerRunId === runId);
}
// sessions.list cache fence input. The terminal entry write (status/endedAt/
// runtimeMs) commits asynchronously after the run-index fence already bumped
// at lifecycle end; without its own fence a list computed in that window
// caches the pre-terminal row indefinitely.
let lifecyclePersistenceVersion = 0;
export function readSessionLifecyclePersistenceVersion() {
    return lifecyclePersistenceVersion;
}
export async function persistGatewaySessionLifecycleEvent(params) {
    const phase = resolveLifecyclePhase(params.event);
    if (!phase) {
        return;
    }
    const sessionEntry = loadSessionEntry(params.sessionKey, {
        ...(params.agentId ? { agentId: params.agentId } : {}),
        clone: false,
    });
    if (!sessionEntry.entry) {
        return;
    }
    const owningSessionId = typeof params.event.sessionId === "string" && params.event.sessionId
        ? params.event.sessionId
        : undefined;
    const exactCronRun = parseCronRunScopeSuffix(sessionEntry.canonicalKey).runId !== undefined;
    let terminalRecovery;
    const persisted = await patchSessionEntryCore({
        storePath: sessionEntry.storePath,
        sessionKey: sessionEntry.canonicalKey,
    }, async (storedEntry) => {
        terminalRecovery = undefined;
        const entry = storedEntry;
        if (exactCronRun &&
            !acceptsCronRunContinuationLifecycleEvent({ entry, event: params.event })) {
            // Exact cron rows transfer lifecycle ownership from the initial run to
            // one claimed continuation. Ready or replaced claims reject late events.
            return null;
        }
        if (isStaleLifecycleEventForSession({
            owningSessionId,
            currentSessionId: entry.sessionId,
            eventRunId: params.event.runId,
            currentRunId: entry.lifecycleRunId,
            eventStartedAt: params.event.data?.startedAt,
            currentStartedAt: entry.startedAt,
        })) {
            return null;
        }
        const eventRunId = normalizeLifecycleRunId(params.event.runId);
        const eventClientRunId = normalizeLifecycleRunId(params.event.clientRunId);
        const terminalRunId = normalizeLifecycleRunId(entry.lastRunId);
        if (phase === "start" &&
            entry.status !== "running" &&
            terminalRunId !== undefined &&
            (eventRunId === terminalRunId || eventClientRunId === terminalRunId)) {
            // A delayed start from a terminalized run must not reopen the row after
            // its end write commits; lifecycle events are delivered in order, but
            // their async persistence can settle out of order.
            return null;
        }
        const patch = derivePersistedSessionLifecyclePatch({
            entry,
            event: params.event,
        });
        const recoveryTerminalRunId = normalizeLifecycleRunId(params.event.runId);
        const recoveryTerminalIsCurrent = params.event.mainSessionRestartRecovery === true &&
            params.event.lifecycleGeneration === getAgentEventLifecycleGeneration() &&
            recoveryTerminalRunId !== undefined &&
            (phase === "end" || phase === "error");
        const terminalOutcome = recoveryTerminalIsCurrent
            ? resolveSettledLifecycleTerminalOutcome(params.event)
            : undefined;
        if (terminalOutcome && recoveryTerminalRunId && Object.keys(patch).length > 0) {
            terminalRecovery = {
                runId: recoveryTerminalRunId,
                outcome: terminalOutcome,
            };
        }
        return Object.keys(patch).length > 0 ? patch : null;
    }, {
        skipMaintenance: true,
        takeCacheOwnership: true,
        requireWriteSuccess: true,
        ...(params.assertCommitAllowed ? { assertCommitAllowed: params.assertCommitAllowed } : {}),
    });
    if (persisted && terminalRecovery) {
        const message = `main-session restart recovery terminal: session=${sessionEntry.canonicalKey} run=${terminalRecovery.runId} status=${terminalRecovery.outcome.status} reason=${terminalRecovery.outcome.reason}`;
        restartRecoveryLog[terminalRecovery.outcome.status === "ok" ? "info" : "warn"](message);
    }
    lifecyclePersistenceVersion += 1;
}
