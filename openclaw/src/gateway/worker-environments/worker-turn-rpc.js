import { randomUUID } from "node:crypto";
import { recordRuntimeActionDecision } from "../../audit/runtime-action-decision.js";
import { safeEqualSecret } from "../../security/secret-equal.js";
import { admitWorkerConnection, validateWorkerConnectionIdentity, } from "./admission.js";
import { sameWorkerSessionTurnClaim } from "./placement-record.js";
import { serializeWorkerSessionToolResult, workerSessionToolErrorResult, } from "./worker-session-tool-result.js";
import { createWorkerComputerRpc, } from "./worker-turn-computer-rpc.js";
export function createWorkerTurnRpc(options) {
    const { store } = options;
    const inference = options.inference;
    const now = options.now;
    const withLock = options.withLock;
    const observedAckCursors = new Map();
    const pendingTerminalTurnFences = new Map();
    const terminalTurnFences = new Map();
    const workerAdmissionReceiptScope = randomUUID();
    let workerAdmissionOrdinal = 0;
    const placementClaim = (identity) => identity.turnClaim ?? undefined;
    const processTurnBinding = (identity) => {
        const turnClaim = placementClaim(identity);
        return turnClaim ? { turnClaim, credentialHash: identity.credentialHash } : undefined;
    };
    const admitWorkerAt = (admission, expectedBuild, nowMs) => {
        const claim = admission.sessionId !== null
            ? options.placementStore?.readWorkerTurnClaim({
                sessionId: admission.sessionId,
                environmentId: admission.environmentId,
                ownerEpoch: admission.ownerEpoch,
            })
            : undefined;
        return admitWorkerConnection({
            store,
            admission,
            expectedBuild,
            nowMs,
            ...(claim ? { turnClaim: claim } : {}),
            allowExpiredCredential: true,
        });
    };
    const finishWorkerAdmission = (admission, result, capability) => {
        if (!capability) {
            return result;
        }
        const reasonCode = result.ok
            ? "worker_admission_gate_allowed"
            : `worker_admission_${result.reason ?? "failed"}`.replaceAll("-", "_");
        workerAdmissionOrdinal += 1;
        void capability
            .run((identity) => recordRuntimeActionDecision({
            token: identity.executionIdentityToken,
            family: "worker",
            operation: "admit",
            outcome: result.ok ? "allowed" : "denied",
            coverageState: "enforced",
            reasonCode,
            owner: "worker-runtime",
            decisionBoundary: "gateway.worker-admission",
            policyRefs: [
                "worker:credential",
                "worker:build",
                "worker:owner-epoch",
                "worker:turn-claim",
            ],
            summary: result.ok
                ? "The current worker credential, build, owner epoch, and turn claim passed admission."
                : "Worker admission was denied by the current credential, build, owner, or claim gate.",
            remediation: result.ok
                ? []
                : [
                    {
                        code: "reprovision_worker",
                        text: "Redispatch the session so the worker receives the current build and credential binding.",
                    },
                ],
            discriminator: JSON.stringify([
                admission.sessionId,
                admission.runId,
                admission.environmentId,
                admission.ownerEpoch,
                workerAdmissionReceiptScope,
                workerAdmissionOrdinal,
            ]),
        }))
            // Diagnostic evidence must not revive or alter a worker admission whose owner closed.
            .catch(() => undefined);
        return result;
    };
    const matchesTurnBinding = (left, right) => sameWorkerSessionTurnClaim(left.turnClaim, right.turnClaim) &&
        safeEqualSecret(left.credentialHash, right.credentialHash);
    const recordAckCursor = (binding, cursor) => {
        const current = observedAckCursors.get(binding.turnClaim.sessionId);
        const currentTurn = current && matchesTurnBinding(current, binding) ? current : undefined;
        const next = {
            ...binding,
            transcriptSeq: "transcriptSeq" in cursor
                ? Math.max(currentTurn?.transcriptSeq ?? 0, cursor.transcriptSeq)
                : (currentTurn?.transcriptSeq ?? 0),
            liveSeq: "liveSeq" in cursor
                ? Math.max(currentTurn?.liveSeq ?? 0, cursor.liveSeq)
                : (currentTurn?.liveSeq ?? 0),
        };
        observedAckCursors.set(binding.turnClaim.sessionId, next);
        return next;
    };
    const observedAckCursorFor = (binding) => {
        const observed = observedAckCursors.get(binding.turnClaim.sessionId);
        return observed && matchesTurnBinding(observed, binding) ? observed : undefined;
    };
    const validateWorkerPlacement = (identity) => {
        if (identity.sessionId === null && identity.runId === null) {
            return "sessionless";
        }
        if (!options.placementStore) {
            return "invalid";
        }
        const claim = placementClaim(identity);
        return claim && options.placementStore.validateWorkerTurn(claim) ? "durable" : "invalid";
    };
    const isTerminalLiveEvent = (request) => request.event.kind === "lifecycle" &&
        (request.event.payload.phase === "finishing" ||
            request.event.payload.phase === "end" ||
            (request.event.payload.phase === "error" &&
                (request.event.payload.aborted === true ||
                    request.event.payload.fallbackExhaustedFailure === true)));
    const validateAttachedWorkerRequest = (identity, runEpoch, request) => {
        if (options.isStopping()) {
            return { ok: false, closeReason: "environment-unavailable" };
        }
        const placement = validateWorkerPlacement(identity);
        if (placement === "invalid") {
            return { ok: false, closeReason: "placement-mismatch" };
        }
        const turnBinding = processTurnBinding(identity);
        const terminalFence = identity.sessionId
            ? terminalTurnFences.get(identity.sessionId)
            : undefined;
        if (turnBinding && terminalFence && matchesTurnBinding(terminalFence, turnBinding)) {
            const isReplay = (request.kind === "transcript" && request.seq <= terminalFence.transcriptSeq) ||
                (request.kind === "live" && request.seq <= terminalFence.liveSeq);
            if (!isReplay) {
                return { ok: false, closeReason: "placement-mismatch" };
            }
        }
        const credential = store.getCredential(identity.environmentId);
        if (!credential || !safeEqualSecret(credential.credentialHash, identity.credentialHash)) {
            return { ok: false, closeReason: "credential-replaced" };
        }
        // TTL limits unattached admission. An exact durable turn stays usable,
        // including reconnects, until its terminal ACK or placement fence.
        if (now() >= credential.expiresAtMs && placement !== "durable") {
            return { ok: false, closeReason: "credential-expired" };
        }
        const environment = store.get(identity.environmentId);
        if (!environment || environment.destroyRequestedAtMs !== null) {
            return { ok: false, closeReason: "environment-unavailable" };
        }
        if (runEpoch !== identity.ownerEpoch ||
            runEpoch !== credential.ownerEpoch ||
            runEpoch !== environment.ownerEpoch) {
            return { ok: false, reason: "epoch-mismatch" };
        }
        if (environment.state !== "attached" ||
            !identity.sessionId ||
            credential.sessionId !== identity.sessionId ||
            environment.attachedSessionIds.length !== 1 ||
            environment.attachedSessionIds[0] !== identity.sessionId) {
            return { ok: false, reason: "session-not-attached" };
        }
        if (turnBinding && terminalFence && !matchesTurnBinding(terminalFence, turnBinding)) {
            // Credential rotation identifies a new process turn even when a caller
            // intentionally reuses its durable run id (for example, cron sessions).
            terminalTurnFences.delete(turnBinding.turnClaim.sessionId);
        }
        return { ok: true };
    };
    const commitTranscript = (identity, request) => withLock(identity.environmentId, async () => {
        const binding = validateAttachedWorkerRequest(identity, request.runEpoch, {
            kind: "transcript",
            seq: request.seq,
        });
        if (!binding.ok) {
            return binding;
        }
        if (!options.applyTranscriptCommit) {
            return { ok: false, closeReason: "gateway-unavailable" };
        }
        const result = await options.applyTranscriptCommit({ identity, request });
        // Transcript persistence awaits outside the placement transaction. Revalidate the durable
        // claim before exposing an ACK so reclamation cannot admit both owners for one session.
        const currentBinding = validateAttachedWorkerRequest(identity, request.runEpoch, {
            kind: "transcript",
            seq: request.seq,
        });
        if (!currentBinding.ok) {
            return currentBinding;
        }
        // Stale base is a terminal sequenced outcome. Advance its durable cursor
        // so the next worker commit cannot reuse the consumed sequence number.
        if (result.ok || result.reason === "stale-base-leaf") {
            const placement = placementClaim(identity);
            const processTurn = processTurnBinding(identity);
            if (!placement || !processTurn) {
                return { ok: false, closeReason: "placement-mismatch" };
            }
            options.placementStore?.updateAckCursors({ claim: placement, transcriptSeq: request.seq });
            recordAckCursor(processTurn, { transcriptSeq: request.seq });
        }
        return result;
    });
    const validateTool = (identity, toolName) => {
        const requestAdmission = validateAttachedWorkerRequest(identity, identity.ownerEpoch, {
            kind: "session-tool",
        });
        if (!requestAdmission.ok) {
            return "closeReason" in requestAdmission
                ? requestAdmission
                : { ok: false, closeReason: "placement-mismatch" };
        }
        const binding = placementClaim(identity);
        if (!binding || !options.placementStore?.isWorkerTurnToolAuthorized(binding, toolName)) {
            return { ok: false, closeReason: "method-not-allowed" };
        }
        return { ok: true };
    };
    const executeComputer = createWorkerComputerRpc({
        execute: options.executeComputer,
        validate: (identity) => validateTool(identity, "computer"),
    });
    const executeSessionTool = async (identity, toolName, request, signal) => {
        const validate = () => validateTool(identity, toolName);
        const admitted = validate();
        if (!admitted.ok) {
            return admitted;
        }
        if (!options.executeSessionTool) {
            return { ok: false, reason: "gateway-unavailable" };
        }
        const operation = toolName === "sessions_spawn" && "task" in request
            ? { toolName, request }
            : toolName === "sessions_send" && "sessionKey" in request
                ? { toolName, request }
                : toolName === "portal" && "action" in request
                    ? { toolName, request }
                    : toolName === "github_publish"
                        ? { toolName, request }
                        : undefined;
        if (!operation) {
            return { ok: false, closeReason: "invalid-frame" };
        }
        let result;
        try {
            result = await options.executeSessionTool({
                identity,
                ...operation,
                ...(signal ? { signal } : {}),
            });
        }
        catch (error) {
            result = {
                resultJson: serializeWorkerSessionToolResult(workerSessionToolErrorResult(error)),
            };
        }
        // The tool may have awaited provider provisioning or another session turn.
        // Neither success nor failure may return after the source turn or placement was revoked.
        const current = validate();
        return current.ok ? { ok: true, result } : current;
    };
    const applyLiveEvent = (identity, request) => {
        const binding = validateAttachedWorkerRequest(identity, request.runEpoch, {
            kind: "live",
            seq: request.seq,
        });
        if (!binding.ok) {
            if ("closeReason" in binding) {
                return binding;
            }
            return { ok: false, details: { reason: binding.reason } };
        }
        if (request.runId !== identity.runId) {
            return { ok: false, closeReason: "placement-mismatch" };
        }
        if (!options.liveEvents) {
            return { ok: false, closeReason: "gateway-unavailable" };
        }
        // The caller holds the environment lock, preserving order with transcript
        // commits and the terminal mutation fence while this synchronous receiver runs.
        const result = options.liveEvents.apply({ identity, request });
        if (result.ok) {
            const processTurn = processTurnBinding(identity);
            if (!processTurn) {
                return { ok: false, closeReason: "placement-mismatch" };
            }
            recordAckCursor(processTurn, { liveSeq: result.result.ackedSeq });
        }
        return result;
    };
    const pushLiveEvent = async (identity, request) => {
        return await withLock(identity.environmentId, async () => {
            const placement = placementClaim(identity);
            const processTurn = processTurnBinding(identity);
            const observed = processTurn ? observedAckCursorFor(processTurn) : undefined;
            const wasNewSequence = request.seq > (observed?.liveSeq ?? 0);
            const result = applyLiveEvent(identity, request);
            if (!result.ok || !placement || !processTurn) {
                return result;
            }
            const pending = pendingTerminalTurnFences.get(placement.sessionId);
            if (pending && !matchesTurnBinding(pending, processTurn)) {
                pendingTerminalTurnFences.delete(placement.sessionId);
            }
            if (isTerminalLiveEvent(request) && wasNewSequence) {
                pendingTerminalTurnFences.set(placement.sessionId, {
                    ...processTurn,
                    terminalLiveSeq: request.seq,
                });
            }
            const terminal = pendingTerminalTurnFences.get(placement.sessionId);
            if (terminal &&
                matchesTurnBinding(terminal, processTurn) &&
                result.result.ackedSeq >= terminal.terminalLiveSeq) {
                // Only finishing authority crosses the durable boundary. Its live cursor
                // and workspace-result recovery fence commit in one placement transaction.
                options.placementStore?.updateAckCursors({
                    claim: placement,
                    liveSeq: result.result.ackedSeq,
                });
                // A gap fill can ACK a previously buffered terminal event. Fence from
                // the observed high-water marks, not only from the request carrying it.
                terminalTurnFences.set(placement.sessionId, observedAckCursorFor(processTurn) ??
                    recordAckCursor(processTurn, { liveSeq: result.result.ackedSeq }));
                pendingTerminalTurnFences.delete(placement.sessionId);
            }
            return result;
        });
    };
    const revalidateInference = (identity, request) => {
        if (request.sessionId !== identity.sessionId) {
            return "session-not-attached";
        }
        const binding = validateAttachedWorkerRequest(identity, request.runEpoch, {
            kind: "inference",
        });
        return binding.ok ? null : "reason" in binding ? binding.reason : "session-not-attached";
    };
    const startInference = (identity, request, sink) => {
        if (request.sessionId !== identity.sessionId || request.runId !== identity.runId) {
            return { ok: false, reason: "session-not-attached" };
        }
        const binding = validateAttachedWorkerRequest(identity, request.runEpoch, {
            kind: "inference",
        });
        if (!binding.ok) {
            return binding;
        }
        return inference.start({
            identity,
            request,
            sink,
            revalidate: () => revalidateInference(identity, request),
        });
    };
    const cancelInference = (identity, request) => {
        if (request.sessionId !== identity.sessionId || request.runId !== identity.runId) {
            return { ok: false, reason: "session-not-attached" };
        }
        const binding = validateAttachedWorkerRequest(identity, request.runEpoch, {
            kind: "inference",
        });
        if (!binding.ok) {
            return binding;
        }
        return inference.cancel({
            identity,
            request,
            revalidate: () => revalidateInference(identity, request),
        });
    };
    return {
        admitWorker: async (admission) => {
            const claim = admission.sessionId === null || admission.runId === null
                ? undefined
                : options.placementStore?.readWorkerTurnClaim({
                    sessionId: admission.sessionId,
                    environmentId: admission.environmentId,
                    ownerEpoch: admission.ownerEpoch,
                });
            const capability = claim?.runId === admission.runId
                ? options.placementStore?.getExecutionIdentityCapability?.(claim)
                : undefined;
            const finish = (result) => finishWorkerAdmission(admission, result, capability);
            if (options.isStopping()) {
                return finish({ ok: false, reason: "environment-unavailable" });
            }
            const preflightAtMs = now();
            const preflight = admitWorkerAt(admission, admission.handshake, preflightAtMs);
            if (!preflight.ok) {
                return finish(preflight);
            }
            if (preflightAtMs >= preflight.identity.credentialExpiresAtMs) {
                const placement = placementClaim(preflight.identity);
                if (!placement || !options.placementStore?.validateWorkerTurn(placement)) {
                    return finish({ ok: false, reason: "credential-expired" });
                }
            }
            let expectedBuild;
            try {
                expectedBuild = await options.prepareInstallation("bundle");
            }
            catch {
                return finish({ ok: false, reason: "environment-unavailable" });
            }
            if (options.isStopping()) {
                return finish({ ok: false, reason: "environment-unavailable" });
            }
            const admittedAtMs = now();
            const admitted = admitWorkerAt(admission, expectedBuild, admittedAtMs);
            if (!admitted.ok) {
                return finish(admitted);
            }
            const expired = admittedAtMs >= admitted.identity.credentialExpiresAtMs;
            if (!options.placementStore ||
                (admitted.identity.sessionId === null && admitted.identity.runId === null)) {
                return finish(expired ? { ok: false, reason: "credential-expired" } : admitted);
            }
            const placement = placementClaim(admitted.identity);
            if (!placement || !options.placementStore.validateWorkerTurn(placement)) {
                return finish({
                    ok: false,
                    reason: expired ? "credential-expired" : "placement-mismatch",
                });
            }
            return finish(admitted);
        },
        validateWorkerConnection: (identity) => {
            if (options.isStopping()) {
                return "environment-unavailable";
            }
            const placement = validateWorkerPlacement(identity);
            if (placement === "invalid") {
                return "placement-mismatch";
            }
            const environmentFailure = validateWorkerConnectionIdentity({
                store,
                identity,
                nowMs: now(),
            });
            if (environmentFailure &&
                !(environmentFailure === "credential-expired" && placement === "durable")) {
                return environmentFailure;
            }
            return null;
        },
        commitTranscript,
        pushLiveEvent,
        executeSessionTool,
        executeComputer,
        startInference,
        cancelInference,
        cancelInferenceForSession: (params) => inference.cancelSession(params.sessionId, params.runId),
        hasInferenceForSession: (sessionId, runId) => inference.hasSession(sessionId, runId),
        resolveInferenceSessionForRunId: (runId) => inference.resolveSessionIdForRunId(runId),
        clear: () => {
            observedAckCursors.clear();
            pendingTerminalTurnFences.clear();
            terminalTurnFences.clear();
        },
    };
}
