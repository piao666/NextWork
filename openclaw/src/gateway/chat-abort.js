// Gateway chat/agent abort tracking.
// Registers active run abort controllers and projects in-flight chat state.
import { asDateTimestampMs, isFutureDateTimestampMs, resolveDateTimestampMs, resolveExpiresAtMsFromDurationMs, } from "@openclaw/normalization-core/number-coercion";
import { createAgentRunRestartAbortError } from "../agents/run-termination.js";
import { readToolValidationErrorSummary } from "../agents/tool-error-summary.js";
import { isAbortRequestText } from "../auto-reply/reply/abort-primitives.js";
import { tryResolveLegacyCompatibilityAgentId } from "../config/legacy.default-agent-owner.js";
import { emitAgentEvent, getAgentEventLifecycleGeneration, } from "../infra/agent-events.js";
import { releaseAgentRunDelegatedAuthority, } from "../infra/agent-run-registry.js";
import { jsonUtf8Bytes } from "../infra/json-utf8-bytes.js";
import { notifyChatAbortControllerRemoved } from "./chat-abort-lifecycle-internal.js";
import { resolveChatRunOwnerAgentId } from "./chat-run-owner.js";
import { projectLiveAssistantBufferedText } from "./live-chat-projector.js";
import { createChatAbortMarker, } from "./server-chat-state.js";
import { resolveRequestedSessionAgentId } from "./session-request-agent.js";
import { resolveSessionSubscriptionKey, resolveSessionSubscriptionKeys, } from "./session-subscription-keys.js";
const DEFAULT_CHAT_RUN_ABORT_GRACE_MS = 60000;
export function projectInFlightRunSnapshot(params) {
    const run = params.chatRunState.runs.get(params.runId);
    const projected = projectLiveAssistantBufferedText(params.chatRunState.resolveBuffer(params.runId).text, { suppressLeadFragments: true });
    const plan = run?.planSnapshot;
    const events = run?.progressSnapshot?.events;
    return {
        runId: params.runId,
        text: projected.suppress ? "" : projected.text,
        ...(params.startedAtMs === undefined ? {} : { startedAt: params.startedAtMs }),
        ...(params.sessionAbortable ? { sessionAbortable: true } : {}),
        ...(plan ? { plan } : {}),
        ...(events?.length ? { events } : {}),
    };
}
export function isChatStopCommandText(text) {
    return isAbortRequestText(text);
}
function createChatAbortSignalReason(stopReason) {
    if (stopReason === "restart") {
        return createAgentRunRestartAbortError();
    }
    if (stopReason !== "timeout") {
        return undefined;
    }
    const reason = new Error("chat run timed out");
    reason.name = "TimeoutError";
    return reason;
}
export function resolveChatRunExpiresAtMs(params) {
    const { now, timeoutMs, graceMs = DEFAULT_CHAT_RUN_ABORT_GRACE_MS, minMs = 2 * 60000, maxMs = 24 * 60 * 60000, } = params;
    const safeNow = asDateTimestampMs(now);
    if (safeNow === undefined) {
        return 0;
    }
    const boundedTimeoutMs = Math.max(0, timeoutMs);
    const targetDurationMs = boundedTimeoutMs + graceMs;
    const target = resolveExpiresAtMsFromDurationMs(targetDurationMs, { nowMs: safeNow });
    const min = resolveExpiresAtMsFromDurationMs(minMs, { nowMs: safeNow });
    const max = resolveExpiresAtMsFromDurationMs(maxMs, { nowMs: safeNow });
    if (target === undefined || min === undefined || max === undefined) {
        return 0;
    }
    return Math.min(max, Math.max(min, target));
}
export function resolveAgentRunExpiresAtMs(params) {
    const graceMs = Math.max(0, params.graceMs ?? DEFAULT_CHAT_RUN_ABORT_GRACE_MS);
    return resolveChatRunExpiresAtMs({
        now: params.now,
        timeoutMs: params.timeoutMs,
        graceMs,
        minMs: graceMs,
        maxMs: Math.max(0, params.timeoutMs) + graceMs,
    });
}
export function registerChatAbortController(params) {
    const controller = new AbortController();
    const bindAgentRunDelegatedAuthority = (authority) => {
        const entry = params.chatAbortControllers.get(params.runId);
        if (entry?.controller !== controller ||
            !entry.operationalRunInstance ||
            authority.operationalRunInstance !== entry.operationalRunInstance) {
            throw new Error("agent run authority does not belong to this controller registration");
        }
        if (entry.agentRunDelegatedAuthority && entry.agentRunDelegatedAuthority !== authority) {
            throw new Error("agent run controller already owns a different authority");
        }
        entry.agentRunDelegatedAuthority = authority;
    };
    let executionStarted = false;
    const markExecutionStarted = () => {
        if (executionStarted) {
            return false;
        }
        const entry = params.chatAbortControllers.get(params.runId);
        if (entry?.controller !== controller || controller.signal.aborted) {
            return false;
        }
        executionStarted = true;
        entry.executionStarted = true;
        if (entry.kind !== "agent") {
            return true;
        }
        const now = Date.now();
        if (!isFutureDateTimestampMs(entry.expiresAtMs, { nowMs: now })) {
            return true;
        }
        entry.expiresAtMs = resolveAgentRunExpiresAtMs({
            now,
            timeoutMs: params.timeoutMs,
        });
        return true;
    };
    const cleanup = (opts) => {
        const entry = params.chatAbortControllers.get(params.runId);
        if (entry?.controller === controller) {
            // This registration carries the exact operational instance. Close its
            // capability before terminal cleanup can observe a same-run successor.
            if (entry.agentRunDelegatedAuthority) {
                releaseAgentRunDelegatedAuthority(entry.agentRunDelegatedAuthority);
            }
            if (opts?.force === true) {
                removeChatAbortControllerEntry(params.chatAbortControllers, params.runId, entry);
                return;
            }
            entry.registrationCleanupRequested = true;
            // Terminal event handling owns final removal once the event has been
            // observed. Runs that never emitted a terminal event still clean up here.
            if (entry.projectSessionTerminalPending === true) {
                return;
            }
            const persistence = entry.projectSessionTerminalPersistence;
            if (persistence) {
                void persistence
                    .then(() => {
                    if (params.chatAbortControllers.get(params.runId)?.controller === controller) {
                        removeChatAbortControllerEntry(params.chatAbortControllers, params.runId, entry);
                    }
                })
                    .catch(() => {
                    if (params.chatAbortControllers.get(params.runId)?.controller === controller) {
                        removeChatAbortControllerEntry(params.chatAbortControllers, params.runId, entry);
                    }
                });
                return;
            }
            removeChatAbortControllerEntry(params.chatAbortControllers, params.runId, entry);
        }
    };
    if (!params.sessionKey || params.chatAbortControllers.has(params.runId)) {
        // Duplicate run ids keep their fresh controller for caller cancellation, but
        // do not replace the registered entry that owns active-run projection.
        return {
            controller,
            registered: false,
            markExecutionStarted,
            bindAgentRunDelegatedAuthority,
            cleanup,
        };
    }
    const rawNow = params.now ?? Date.now();
    const now = resolveDateTimestampMs(rawNow, 0);
    const explicitExpiresAtMs = params.expiresAtMs === undefined ? undefined : (asDateTimestampMs(params.expiresAtMs) ?? 0);
    const entry = {
        controller,
        sessionId: params.sessionId,
        sessionKey: params.sessionKey,
        lifecycleGeneration: params.lifecycleGeneration ?? getAgentEventLifecycleGeneration(),
        operationalRunInstance: params.operationalRunInstance,
        agentId: normalizeActiveAgentId(params.agentId),
        startedAtMs: now,
        executionStarted: false,
        expiresAtMs: explicitExpiresAtMs ??
            resolveChatRunExpiresAtMs({ now: rawNow, timeoutMs: params.timeoutMs }),
        ownerConnId: params.ownerConnId,
        ownerDeviceId: params.ownerDeviceId,
        providerId: normalizeProviderIdForActiveRun(params.providerId),
        authProviderId: normalizeProviderIdForActiveRun(params.authProviderId),
        controlUiVisible: params.controlUiVisible,
        isAbortable: params.isAbortable,
        onRemoved: params.onRemoved,
        projectSessionActive: true,
        kind: params.kind,
        turnKind: params.turnKind,
    };
    params.chatAbortControllers.set(params.runId, entry);
    return {
        controller,
        registered: true,
        entry,
        markExecutionStarted,
        bindAgentRunDelegatedAuthority,
        cleanup,
    };
}
function normalizeProviderIdForActiveRun(providerId) {
    const trimmed = providerId?.trim().toLowerCase();
    return trimmed || undefined;
}
function normalizeActiveAgentId(agentId) {
    const trimmed = agentId?.trim().toLowerCase();
    return trimmed || undefined;
}
/**
 * Snapshot the live assistant text of any in-flight run for a session+agent. Used
 * by chat.history so a run that kept streaming while the client was switched away
 * — whose deltas the gateway delivered to a delivery key this client is no longer
 * subscribed to — is restored on switch-back.
 *
 * Matches a run the same way sessions.list's active-run projection does: an abort
 * entry can hold the requested key while chat run state holds the canonical store
 * key, so accept a match on EITHER `requestedSessionKey` or `canonicalSessionKey`,
 * scoping the shared "global" session by agent. Only runs still projected active
 * (`projectSessionActive !== false`, matching sessions.list; the terminal lifecycle
 * flips it to false), not aborted, and visible chat-send runs are returned, so a
 * finalized run — already in persisted history — is not duplicated and hidden
 * agent runs cannot be adopted by chat clients that will not receive their final
 * events.
 */
export function resolveInFlightRunSnapshot(params) {
    const matchesKey = (entry, key) => {
        if (entry.sessionKey !== key) {
            return false;
        }
        if (key !== "global") {
            return true;
        }
        const requestedAgentId = normalizeActiveAgentId(params.agentId) ?? normalizeActiveAgentId(params.defaultAgentId);
        if (!requestedAgentId) {
            return false;
        }
        const runAgentId = normalizeActiveAgentId(entry.agentId) ?? normalizeActiveAgentId(params.defaultAgentId);
        return runAgentId === requestedAgentId;
    };
    // Some callers/tests run without populated run state; guard like
    // collectTrackedActiveSessionRuns so a missing map is a no-op, not a throw.
    if (!(params.chatAbortControllers instanceof Map)) {
        return undefined;
    }
    // Pick the newest matching run rather than the first iterated. If a fast
    // restart/retry/stale-controller race leaves two active entries for the same
    // (sessionKey, agentId), Map insertion order is not a meaningful selector;
    // the latest `startedAtMs` is the run a switching-back client wants, and the
    // runId tie-break keeps the choice deterministic when timestamps collide.
    let best;
    for (const [runId, entry] of params.chatAbortControllers) {
        // Active unless explicitly projected inactive — mirrors sessions.list's
        // collectTrackedActiveSessionRuns (`projectSessionActive !== false`), so a run
        // that indicator shows active is never silently dropped here.
        if (entry.projectSessionActive === false ||
            entry.controlUiVisible === false ||
            entry.controller.signal.aborted ||
            entry.kind === "agent") {
            continue;
        }
        if (!matchesKey(entry, params.requestedSessionKey) &&
            !matchesKey(entry, params.canonicalSessionKey)) {
            continue;
        }
        const newer = best === undefined || entry.startedAtMs > best.startedAtMs;
        const tie = best !== undefined && entry.startedAtMs === best.startedAtMs && runId > best.runId;
        if (newer || tie) {
            best = { runId, startedAtMs: entry.startedAtMs };
        }
    }
    if (best === undefined) {
        return undefined;
    }
    // Adopt the run even when no assistant text is buffered yet. Some runtimes
    // (e.g. Codex) do not stream incremental assistant text — the result exists
    // only at completion — so there is nothing to show mid-run, but the client
    // should still adopt the run and show a `streaming` status (not idle) and
    // render the result cleanly when it lands.
    return projectInFlightRunSnapshot({
        chatRunState: params.chatRunState,
        runId: best.runId,
        startedAtMs: best.startedAtMs,
    });
}
export function boundInFlightRunSnapshotForChatHistory(params) {
    if (!params.snapshot) {
        return undefined;
    }
    const messagesBytes = jsonUtf8Bytes(params.messages);
    const snapshotBytes = jsonUtf8Bytes(params.snapshot);
    if (messagesBytes + snapshotBytes <= params.maxBytes) {
        return params.snapshot;
    }
    // Recovery priority is run adoption, authoritative timing, active progress,
    // plan replay, and opportunistic text. Explicit empty projections
    // authoritatively clear stale client state when a richer snapshot cannot fit.
    let bounded = {
        runId: params.snapshot.runId,
        text: "",
        ...(params.snapshot.sessionAbortable ? { sessionAbortable: true } : {}),
        ...(params.snapshot.events ? { events: [] } : {}),
        ...(params.snapshot.plan ? { plan: { steps: [] } } : {}),
    };
    if (params.snapshot.startedAt !== undefined) {
        const candidate = { ...bounded, startedAt: params.snapshot.startedAt };
        if (messagesBytes + jsonUtf8Bytes(candidate) <= params.maxBytes) {
            bounded = candidate;
        }
    }
    if (params.snapshot.events) {
        const events = [...params.snapshot.events];
        while (events.length > 0) {
            const candidate = { ...bounded, events };
            if (messagesBytes + jsonUtf8Bytes(candidate) <= params.maxBytes) {
                bounded = candidate;
                break;
            }
            events.shift();
        }
    }
    if (params.snapshot.plan) {
        const candidate = { ...bounded, plan: params.snapshot.plan };
        if (messagesBytes + jsonUtf8Bytes(candidate) <= params.maxBytes) {
            bounded = candidate;
        }
    }
    if (params.snapshot.text) {
        const candidate = { ...bounded, text: params.snapshot.text };
        if (messagesBytes + jsonUtf8Bytes(candidate) <= params.maxBytes) {
            bounded = candidate;
        }
    }
    return bounded;
}
function resolveChatAbortDeliverySessionKeys(ops, sessionKey, agentId) {
    const scopedAgentId = normalizeActiveAgentId(agentId);
    if (!scopedAgentId) {
        return [sessionKey];
    }
    const canonicalKey = resolveSessionSubscriptionKey(sessionKey, scopedAgentId);
    if (canonicalKey === sessionKey) {
        return [canonicalKey];
    }
    return resolveSessionSubscriptionKeys(sessionKey, scopedAgentId, resolveDefaultGlobalAgentId(ops));
}
function broadcastChatAborted(ops, params) {
    const { runId, sessionKey, stopReason, partialText } = params;
    const errorMessage = readToolValidationErrorSummary(params.errorMessage);
    const explicitAgentId = normalizeActiveAgentId(params.agentId);
    const defaultGlobalAgentId = sessionKey === "global" && !explicitAgentId
        ? normalizeActiveAgentId(resolveDefaultGlobalAgentId(ops))
        : undefined;
    const payloadAgentId = sessionKey === "global" ? (explicitAgentId ?? defaultGlobalAgentId) : explicitAgentId;
    const payload = {
        runId,
        sessionKey,
        ...(payloadAgentId ? { agentId: payloadAgentId } : {}),
        seq: (ops.agentRunSeq.get(runId) ?? 0) + 1,
        state: "aborted",
        stopReason,
        ...(errorMessage ? { errorMessage } : {}),
        message: partialText
            ? {
                role: "assistant",
                content: [{ type: "text", text: partialText }],
                timestamp: Date.now(),
            }
            : undefined,
    };
    const deliverySessionKeys = resolveChatAbortDeliverySessionKeys(ops, sessionKey, payloadAgentId);
    ops.broadcast("chat", payload, { sessionKeys: deliverySessionKeys });
    for (const deliverySessionKey of deliverySessionKeys) {
        ops.nodeSendToSession(deliverySessionKey, "chat", payload);
    }
}
function resolveDefaultGlobalAgentId(ops) {
    const cfg = ops.getRuntimeConfig?.();
    if (!cfg) {
        return undefined;
    }
    const resolved = resolveRequestedSessionAgentId(cfg, "global");
    return resolved.ok ? resolved.agentId : undefined;
}
export function isChatAbortControllerEntryAbortable(entry) {
    if (entry.controller.signal.aborted) {
        return false;
    }
    try {
        return entry.isAbortable?.(entry) !== false;
    }
    catch {
        return false;
    }
}
export function removeChatAbortControllerEntry(entries, runId, expectedEntry) {
    const entry = entries.get(runId);
    if (!entry || (expectedEntry && entry !== expectedEntry)) {
        return false;
    }
    entries.delete(runId);
    try {
        entry.onRemoved?.();
    }
    catch {
        // Removal owns state cleanup even if a caller-provided release hook fails.
    }
    finally {
        notifyChatAbortControllerRemoved(entry);
    }
    return true;
}
export function abortChatRunById(ops, params) {
    const { runId, sessionKey, stopReason } = params;
    const active = ops.chatAbortControllers.get(runId);
    if (!active) {
        return { aborted: false };
    }
    if (active.sessionKey !== sessionKey) {
        return { aborted: false };
    }
    if (!isChatAbortControllerEntryAbortable(active)) {
        return { aborted: false };
    }
    const bufferedText = ops.chatRunState.resolveBuffer(runId, { final: true }).text;
    const partialText = bufferedText && bufferedText.trim() ? bufferedText : undefined;
    ops.chatRunState.getOrCreate(runId).abortMarker = createChatAbortMarker();
    if (stopReason) {
        active.abortStopReason = stopReason;
    }
    active.projectSessionActive = false;
    // Reserve terminal ownership before abort listeners run; synchronous caller
    // cleanup must not erase the entry before Gateway observes the event below.
    active.projectSessionTerminalPending = true;
    active.projectSessionTerminalObservedAt = undefined;
    active.registrationCleanupRequested = true;
    // Approval cancellation and run abort share this owner so authorization
    // cannot outlive the active run whose controller is about to terminate.
    if (active.agentRunDelegatedAuthority) {
        releaseAgentRunDelegatedAuthority(active.agentRunDelegatedAuthority);
    }
    try {
        ops.onRunAborted?.(runId);
    }
    catch {
        // Approval persistence failure must not prevent the requested run abort.
    }
    active.controller.abort(createChatAbortSignalReason(stopReason));
    ops.chatRunState.clearRun(runId);
    const removed = ops.removeChatRun(runId, runId, sessionKey);
    if (active.controlUiVisible !== false) {
        broadcastChatAborted(ops, {
            runId,
            sessionKey,
            agentId: active.agentId,
            stopReason,
            partialText,
            errorMessage: active.toolErrorSummary,
        });
    }
    emitAgentEvent({
        runId,
        ...(active.lifecycleGeneration ? { lifecycleGeneration: active.lifecycleGeneration } : {}),
        sessionKey,
        sessionId: active.sessionId,
        agentId: active.agentId,
        stream: "lifecycle",
        data: {
            phase: "end",
            status: "cancelled",
            aborted: true,
            stopReason,
            ...(active.toolErrorSummary ? { toolErrorSummary: active.toolErrorSummary } : {}),
            startedAt: active.startedAtMs,
            endedAt: Date.now(),
        },
    });
    // Gateway listeners synchronously stamp the terminal observation. Keep the
    // entry as suspension-visible ownership until its persistence write settles.
    if (ops.chatAbortControllers.get(runId) === active &&
        active.projectSessionTerminalObservedAt === undefined &&
        !active.projectSessionTerminalPersistence) {
        removeChatAbortControllerEntry(ops.chatAbortControllers, runId, active);
    }
    ops.agentRunSeq.delete(runId);
    if (removed?.clientRunId) {
        ops.agentRunSeq.delete(removed.clientRunId);
    }
    return { aborted: true };
}
export function updateChatRunProvider(chatAbortControllers, params) {
    const entry = chatAbortControllers.get(params.runId);
    if (!entry) {
        return false;
    }
    entry.providerId = normalizeProviderIdForActiveRun(params.providerId);
    entry.authProviderId = normalizeProviderIdForActiveRun(params.authProviderId);
    return true;
}
export function abortChatRunsForProvider(ops, params) {
    const providerId = normalizeProviderIdForActiveRun(params.providerId);
    const agentId = normalizeActiveAgentId(params.agentId);
    if (!providerId) {
        return { runIds: [] };
    }
    const compatibilityOwnerAgentId = agentId && tryResolveLegacyCompatibilityAgentId(params.cfg);
    const matches = [...ops.chatAbortControllers.entries()].filter(([, entry]) => {
        if (normalizeProviderIdForActiveRun(entry.authProviderId) !== providerId &&
            normalizeProviderIdForActiveRun(entry.providerId) !== providerId) {
            return false;
        }
        return (!agentId ||
            resolveChatRunOwnerAgentId({
                agentId: entry.agentId,
                sessionKey: entry.sessionKey,
                defaultAgentId: compatibilityOwnerAgentId,
            }) === agentId);
    });
    const runIds = [];
    for (const [runId, entry] of matches) {
        const result = abortChatRunById(ops, {
            runId,
            sessionKey: entry.sessionKey,
            stopReason: params.stopReason,
        });
        if (result.aborted) {
            runIds.push(runId);
        }
    }
    return { runIds };
}
