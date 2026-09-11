import { createHash } from "node:crypto";
import { stableStringify } from "@openclaw/normalization-core";
import { WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES, validateWorkerInferenceEventFrame, validateWorkerInferenceTerminalFrame, validateWorkerInferenceTerminalOutcome, } from "../../../packages/gateway-protocol/src/schema/worker-inference.js";
import { withTimeout } from "../../infra/fs-safe.js";
import { boundedJsonUtf8Bytes } from "../../infra/json-utf8-bytes.js";
import { runWithGatewayIndependentRootWorkContinuation } from "../../process/gateway-work-admission.js";
import { createWorkerInferenceStore, } from "./inference-store.js";
import { serializeWorkerSessionTurnClaim, } from "./placement-record.js";
const DEFAULT_REQUEST_MAX_BYTES = WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES;
// One active turn plus one provider that ignored abort. This prevents repeated
// cancel/restart from creating unbounded provider work without wedging the session forever.
const MAX_PROVIDER_OPERATIONS_PER_SESSION = 2;
function safeRevalidate(revalidate) {
    try {
        return revalidate?.() ?? null;
    }
    catch {
        return "provider-error";
    }
}
function trySend(sink, frame) {
    try {
        sink.send(frame);
        return true;
    }
    catch {
        return false;
    }
}
function terminalError(reason, outcome) {
    const usage = outcome?.type === "done"
        ? outcome.message.usage
        : outcome?.type === "error"
            ? outcome.usage
            : undefined;
    const message = (() => {
        switch (reason) {
            case "model-not-approved":
                return "Model is not approved";
            case "invalid-context":
                return "Inference context is invalid";
            case "epoch-mismatch":
                return "Inference ownership changed";
            case "session-not-attached":
                return "Session is not attached";
            case "provider-error":
                return "Provider request failed";
            case "cancelled":
                return "Inference cancelled";
        }
        return "Provider request failed";
    })();
    return {
        type: "error",
        reason,
        message,
        ...(usage ? { usage } : {}),
    };
}
function validFrameBytes(frame, validate) {
    const measured = boundedJsonUtf8Bytes(frame, WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES);
    if (measured.complete &&
        measured.bytes <= WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES &&
        validate(frame)) {
        return measured.bytes;
    }
    return null;
}
function terminalFrame(entry, outcome, seq = entry.seq + 1) {
    return {
        type: "event",
        event: "worker.inference.terminal",
        payload: {
            runEpoch: entry.request.runEpoch,
            sessionId: entry.request.sessionId,
            runId: entry.request.runId,
            turnId: entry.request.turnId,
            seq,
            outcome,
        },
    };
}
function normalizeTerminalOutcome(entry, outcome) {
    if (!validateWorkerInferenceTerminalOutcome(outcome) ||
        validFrameBytes(terminalFrame(entry, outcome), validateWorkerInferenceTerminalFrame) === null) {
        return terminalError("provider-error");
    }
    return outcome;
}
function matchesIdentity(identity, request) {
    const claim = identity.turnClaim;
    if (!claim ||
        identity.sessionId !== request.sessionId ||
        identity.runId !== request.runId ||
        claim.sessionId !== request.sessionId ||
        claim.runId !== request.runId) {
        return "session-not-attached";
    }
    if (identity.ownerEpoch !== request.runEpoch) {
        return "epoch-mismatch";
    }
    return null;
}
export function createWorkerInferenceManager(options) {
    const store = options.store ?? createWorkerInferenceStore();
    const requestMaxBytes = options.requestMaxBytes ?? DEFAULT_REQUEST_MAX_BYTES;
    const streamMaxBytes = options.streamMaxBytes ?? WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES;
    const active = new Map();
    const operations = new Map();
    const drainingSessionIds = new Set();
    let stopping = false;
    store.recoverPending(terminalError("provider-error"));
    const processFence = (entry) => {
        if (entry.abortReason) {
            return entry.abortReason;
        }
        const bindingError = matchesIdentity(entry.identity, entry.request);
        if (bindingError) {
            return bindingError;
        }
        if (active.get(entry.claimKey) !== entry) {
            return "cancelled";
        }
        return null;
    };
    const durableFence = (entry) => {
        const currentError = processFence(entry);
        if (currentError) {
            return currentError;
        }
        const revalidationError = safeRevalidate(entry.revalidate);
        if (revalidationError) {
            entry.abortReason = revalidationError;
            entry.controller.abort();
            return revalidationError;
        }
        return null;
    };
    const abortEntry = (entry, reason) => {
        if (!entry.abortReason) {
            entry.abortReason = reason;
        }
        if (!entry.controller.signal.aborted) {
            entry.controller.abort();
        }
    };
    const sendTerminal = (entry, outcome) => {
        entry.seq += 1;
        trySend(entry.sink, terminalFrame(entry, outcome, entry.seq));
    };
    const settleAbort = (entry, reason) => {
        if (entry.settled) {
            return true;
        }
        abortEntry(entry, reason);
        let outcome;
        try {
            outcome = store.complete({
                ...entry.storeInput,
                outcome: terminalError(entry.abortReason ?? reason),
            });
        }
        catch {
            return false;
        }
        entry.settled = true;
        if (active.get(entry.claimKey) === entry) {
            active.delete(entry.claimKey);
            sendTerminal(entry, outcome);
        }
        return true;
    };
    const finish = (entry, rawOutcome) => {
        if (entry.settled) {
            return;
        }
        const fence = durableFence(entry);
        const outcome = normalizeTerminalOutcome(entry, fence ? terminalError(fence, rawOutcome) : rawOutcome);
        let storedOutcome;
        try {
            storedOutcome = store.complete({ ...entry.storeInput, outcome });
        }
        catch {
            entry.settled = true;
            if (active.get(entry.claimKey) === entry) {
                active.delete(entry.claimKey);
            }
            return;
        }
        entry.settled = true;
        if (active.get(entry.claimKey) === entry) {
            active.delete(entry.claimKey);
            sendTerminal(entry, storedOutcome);
        }
    };
    const executeEntry = async (entry) => {
        const initialFence = durableFence(entry);
        if (initialFence) {
            finish(entry, terminalError(initialFence));
            return;
        }
        let outcome;
        try {
            const config = options.getConfig?.();
            outcome = await options.execute({
                identity: entry.identity,
                request: entry.request,
                signal: entry.controller.signal,
                emit: (event) => {
                    const fence = durableFence(entry);
                    if (fence) {
                        abortEntry(entry, fence);
                        return;
                    }
                    const nextSeq = entry.seq + 1;
                    const frame = {
                        type: "event",
                        event: "worker.inference.event",
                        payload: {
                            runEpoch: entry.request.runEpoch,
                            sessionId: entry.request.sessionId,
                            runId: entry.request.runId,
                            turnId: entry.request.turnId,
                            seq: nextSeq,
                            event,
                        },
                    };
                    const frameBytes = validFrameBytes(frame, validateWorkerInferenceEventFrame);
                    if (frameBytes === null || entry.streamedBytes + frameBytes > streamMaxBytes) {
                        settleAbort(entry, "provider-error");
                        return;
                    }
                    if (!trySend(entry.sink, frame)) {
                        settleAbort(entry, "provider-error");
                        return;
                    }
                    entry.streamedBytes += frameBytes;
                    entry.seq = nextSeq;
                },
                isCurrent: () => durableFence(entry) === null,
                ...(config ? { config } : {}),
            });
        }
        catch {
            outcome = terminalError(entry.abortReason ?? "provider-error");
        }
        finish(entry, outcome);
    };
    const launchEntry = (entry) => {
        if (entry.launched || entry.settled) {
            return;
        }
        entry.launched = true;
        const operation = runWithGatewayIndependentRootWorkContinuation(() => executeEntry(entry)).catch(() => {
            finish(entry, terminalError(entry.abortReason ?? "provider-error"));
        });
        operations.set(operation, entry.request.sessionId);
        void operation.then(() => operations.delete(operation), () => operations.delete(operation));
    };
    const start = (params) => {
        if (stopping || drainingSessionIds.has(params.request.sessionId)) {
            return { ok: false, reason: "cancelled" };
        }
        const identityError = matchesIdentity(params.identity, params.request);
        if (identityError) {
            return { ok: false, reason: identityError };
        }
        const revalidationError = safeRevalidate(params.revalidate);
        if (revalidationError) {
            return { ok: false, reason: revalidationError };
        }
        const measured = boundedJsonUtf8Bytes(params.request, requestMaxBytes);
        if (!measured.complete || measured.bytes > requestMaxBytes) {
            return { ok: false, reason: "invalid-context" };
        }
        const serialized = stableStringify(params.request);
        const claim = params.identity.turnClaim;
        const claimKey = serializeWorkerSessionTurnClaim(claim);
        const hash = createHash("sha256").update(`${claimKey}\0${serialized}`).digest("hex");
        const existing = active.get(claimKey);
        if (existing) {
            if (existing.request.turnId === params.request.turnId &&
                existing.requestHash === hash &&
                !existing.settled) {
                const retryEntry = existing;
                retryEntry.identity = params.identity;
                retryEntry.sink = params.sink;
                if (params.revalidate) {
                    retryEntry.revalidate = params.revalidate;
                }
                else {
                    delete retryEntry.revalidate;
                }
                return {
                    ok: true,
                    result: { status: "accepted" },
                    launch: () => launchEntry(retryEntry),
                };
            }
            const staleFence = durableFence(existing);
            if (!staleFence) {
                return { ok: false, reason: "invalid-context" };
            }
            settleAbort(existing, staleFence);
            return { ok: false, reason: "invalid-context" };
        }
        for (const concurrent of active.values()) {
            if (concurrent.request.sessionId !== params.request.sessionId) {
                continue;
            }
            const staleFence = durableFence(concurrent);
            if (!staleFence) {
                return { ok: false, reason: "invalid-context" };
            }
            settleAbort(concurrent, staleFence);
            return { ok: false, reason: "invalid-context" };
        }
        const storeInput = {
            environmentId: params.identity.environmentId,
            sessionId: params.request.sessionId,
            runEpoch: params.request.runEpoch,
            runId: params.request.runId,
            turnId: params.request.turnId,
            requestHash: hash,
        };
        let begin;
        try {
            begin = store.begin(storeInput);
        }
        catch {
            return { ok: false, reason: "provider-error" };
        }
        if (begin.kind === "rejected") {
            return { ok: false, reason: "invalid-context" };
        }
        const replayResult = (cachedOutcome) => {
            let launched = false;
            return {
                ok: true,
                result: { status: "replayed" },
                launch: () => {
                    if (launched) {
                        return;
                    }
                    launched = true;
                    const fence = safeRevalidate(params.revalidate);
                    const frame = {
                        type: "event",
                        event: "worker.inference.terminal",
                        payload: {
                            runEpoch: params.request.runEpoch,
                            sessionId: params.request.sessionId,
                            runId: params.request.runId,
                            turnId: params.request.turnId,
                            seq: 1,
                            outcome: fence ? terminalError(fence) : cachedOutcome,
                        },
                    };
                    trySend(params.sink, frame);
                },
            };
        };
        if (begin.kind === "replay") {
            return replayResult(begin.outcome);
        }
        if (begin.kind === "recover") {
            const outcome = terminalError("provider-error");
            let storedOutcome;
            try {
                storedOutcome = store.complete({ ...storeInput, outcome });
            }
            catch {
                return { ok: false, reason: "provider-error" };
            }
            return replayResult(storedOutcome);
        }
        let runningForSession = 0;
        for (const sessionId of operations.values()) {
            if (sessionId === params.request.sessionId) {
                runningForSession += 1;
            }
        }
        if (runningForSession >= MAX_PROVIDER_OPERATIONS_PER_SESSION) {
            try {
                return replayResult(store.complete({ ...storeInput, outcome: terminalError("provider-error") }));
            }
            catch {
                return { ok: false, reason: "provider-error" };
            }
        }
        const entry = {
            claimKey,
            identity: params.identity,
            request: params.request,
            requestHash: hash,
            storeInput,
            sink: params.sink,
            ...(params.revalidate ? { revalidate: params.revalidate } : {}),
            controller: new AbortController(),
            seq: 0,
            streamedBytes: 0,
            launched: false,
            settled: false,
        };
        active.set(claimKey, entry);
        return {
            ok: true,
            result: { status: "accepted" },
            launch: () => launchEntry(entry),
        };
    };
    const cancel = (params) => {
        const identityError = matchesIdentity(params.identity, params.request);
        if (identityError) {
            return { ok: false, reason: identityError };
        }
        const revalidationError = safeRevalidate(params.revalidate);
        if (revalidationError) {
            return { ok: false, reason: revalidationError };
        }
        const claimKey = serializeWorkerSessionTurnClaim(params.identity.turnClaim);
        const entry = active.get(claimKey);
        if (entry?.request.turnId === params.request.turnId) {
            if (!settleAbort(entry, "cancelled")) {
                return { ok: false, reason: "provider-error" };
            }
        }
        else {
            try {
                store.cancelPending({
                    environmentId: params.identity.environmentId,
                    sessionId: params.request.sessionId,
                    runEpoch: params.request.runEpoch,
                    runId: params.request.runId,
                    turnId: params.request.turnId,
                    outcome: terminalError("cancelled"),
                });
            }
            catch {
                return { ok: false, reason: "provider-error" };
            }
        }
        return { ok: true, result: { status: "cancelled" } };
    };
    const cancelWhere = (predicate, reason, onCancel) => {
        let terminalPersistenceFailed = false;
        for (const entry of active.values()) {
            if (predicate(entry)) {
                onCancel?.(entry);
                terminalPersistenceFailed = !settleAbort(entry, reason) || terminalPersistenceFailed;
            }
        }
        return terminalPersistenceFailed;
    };
    const cancelEnvironment = (environmentId, reason = "session-not-attached") => {
        cancelWhere((entry) => entry.identity.environmentId === environmentId, reason);
    };
    const cancelClaim = (claim) => {
        const claimKey = serializeWorkerSessionTurnClaim(claim);
        cancelWhere((entry) => entry.claimKey === claimKey, "session-not-attached");
    };
    const cancelSession = (sessionId, runId) => {
        const cancelledRunIds = new Set();
        cancelWhere((entry) => entry.request.sessionId === sessionId &&
            (runId === undefined || entry.request.runId === runId), "cancelled", (entry) => cancelledRunIds.add(entry.request.runId));
        return [...cancelledRunIds].toSorted();
    };
    const hasSession = (sessionId, runId) => {
        for (const entry of active.values()) {
            if (entry.request.sessionId === sessionId &&
                (runId === undefined || entry.request.runId === runId)) {
                return true;
            }
        }
        return false;
    };
    const hasSessionOperation = (sessionId) => {
        for (const operationSessionId of operations.values()) {
            if (operationSessionId === sessionId) {
                return true;
            }
        }
        return false;
    };
    const beginSessionDrain = (sessionId) => {
        if (drainingSessionIds.has(sessionId)) {
            throw new Error(`Worker inference drain already owns session ${sessionId}`);
        }
        // Block first so cancellation cannot race a replacement provider operation.
        drainingSessionIds.add(sessionId);
        const terminalPersistenceFailed = cancelWhere((entry) => entry.request.sessionId === sessionId, "cancelled");
        const providerOperations = [];
        for (const [operation, operationSessionId] of operations) {
            if (operationSessionId === sessionId) {
                providerOperations.push(operation);
            }
        }
        let released = false;
        return {
            drained: Promise.allSettled(providerOperations).then(() => {
                if (terminalPersistenceFailed) {
                    throw new Error(`Worker inference terminal persistence failed for session ${sessionId}`);
                }
            }),
            hasWork: () => hasSession(sessionId) || hasSessionOperation(sessionId),
            release: () => {
                if (released) {
                    return;
                }
                released = true;
                drainingSessionIds.delete(sessionId);
            },
        };
    };
    const resolveSessionIdForRunId = (runId) => {
        const sessionIds = new Set();
        for (const entry of active.values()) {
            if (entry.request.runId === runId) {
                sessionIds.add(entry.request.sessionId);
            }
        }
        return sessionIds.size === 1 ? sessionIds.values().next().value : undefined;
    };
    const stop = async () => {
        stopping = true;
        cancelWhere(() => true, "provider-error");
        await withTimeout(Promise.allSettled(operations.keys()), options.stopDrainMs ?? 5000, "Worker inference shutdown").catch(() => undefined);
    };
    const manager = {
        start,
        cancel,
        cancelEnvironment,
        cancelClaim,
        cancelSession,
        hasSession,
        resolveSessionIdForRunId,
        stop,
    };
    // Archive-only control stays non-enumerable so the manager's inferred contract remains stable.
    Object.defineProperty(manager, "beginSessionDrain", { value: beginSessionDrain });
    return manager;
}
