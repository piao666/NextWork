import { runWithoutOwnedSessionTranscriptWrites, withOwnedSessionTranscriptWrites, } from "../../../config/sessions/transcript-write-context.js";
import { registerAgentRunContext } from "../../../infra/agent-run-registry.js";
import { formatErrorMessage } from "../../../infra/errors.js";
import { log } from "../logger.js";
import { buildContextEngineCompactionSessionTarget, prepareInitialSessionWriter, } from "./session-bootstrap.js";
const MID_TURN_PRECHECK_CONTINUATION_PROMPT = "Continue from the current transcript after the latest tool result. Do not repeat the original user request, and do not rerun completed tools unless the transcript shows they are still needed.";
export function createEmbeddedRunSessionPromptState(input) {
    const { runParams: params, sessionAgentId, resolvedSessionKey, lifecycleGeneration } = input;
    let activeSessionId = params.sessionId;
    let activeSessionFile = params.sessionFile;
    let activeSessionTarget = buildContextEngineCompactionSessionTarget({
        agentId: params.agentId ?? sessionAgentId,
        config: params.config,
        sessionFile: activeSessionFile,
        sessionId: activeSessionId,
        sessionKey: resolvedSessionKey,
        sessionTarget: params.sessionTarget,
    });
    const expectedWriterRunId = params.sessionTarget?.expectedWriterRunId?.trim();
    const existingWriterFence = expectedWriterRunId
        ? {
            expectedLifecycleRevision: params.sessionTarget?.expectedLifecycleRevision,
            expectedWriterRunId,
        }
        : undefined;
    const initialWriter = prepareInitialSessionWriter({
        runParams: params,
        target: activeSessionTarget,
    });
    const initialTarget = initialWriter ? { ...activeSessionTarget } : undefined;
    let sessionTargetAdopted = false;
    let committedCompactionSuccessor;
    // Only retries after this run mutates its transcript may wait for deferred projection work.
    // Fresh attempts retain the projection owner's bounded, retryable failure contract.
    let settleOwnedTranscriptProjection = false;
    let suppressNextUserMessagePersistence = params.suppressNextUserMessagePersistence ?? false;
    let activePrompt = {
        persisted: suppressNextUserMessagePersistence,
        internal: false,
    };
    const notifySessionIdChanged = () => {
        // Update host provenance before callbacks can close the exact run owner.
        registerAgentRunContext(params.runId, { sessionId: activeSessionId, lifecycleGeneration });
        params.replyOperation?.updateSessionId(activeSessionId);
        params.onSessionIdChanged?.(activeSessionId);
    };
    const adoptSessionId = (nextSessionId) => {
        if (!nextSessionId || nextSessionId === activeSessionId) {
            return;
        }
        activeSessionId = nextSessionId;
        notifySessionIdChanged();
    };
    const capturePreparedCompactionTarget = (target) => {
        activeSessionId = target.sessionId;
        activeSessionFile = target.sessionFile;
        activeSessionTarget = target.sessionTarget;
        sessionTargetAdopted = true;
    };
    const recordCommittedCompactionSuccessor = (accepted) => {
        // Commit-edge bookkeeping only: observers may cancel before the patch promise
        // returns, so neither notification callbacks nor another await belongs here.
        committedCompactionSuccessor = accepted;
        capturePreparedCompactionTarget(accepted);
    };
    const notifyCompactionSessionAdopted = (previousSessionId) => {
        if (previousSessionId && previousSessionId !== activeSessionId) {
            notifySessionIdChanged();
        }
    };
    // Internal control prompts are model-only context, never operator-authored transcript turns.
    const activateInternalPrompt = (prompt) => {
        activePrompt = { override: prompt, persisted: true, internal: true };
        suppressNextUserMessagePersistence = true;
    };
    const onUserMessagePersisted = (message) => {
        const messageMetadata = message;
        const blockedBeforeAgentRun = messageMetadata["__openclaw"]?.beforeAgentRunBlocked;
        const markCurrentUserMessagePersisted = () => {
            activePrompt.persisted = true;
            params.onUserMessagePersisted?.(message);
        };
        const recorder = params.userTurnTranscriptRecorder;
        if (!recorder) {
            markCurrentUserMessagePersisted();
            return;
        }
        const markWhenPersisted = (persisted) => {
            if (persisted?.message || recorder.hasPersisted()) {
                markCurrentUserMessagePersisted();
            }
        };
        const canonicalPersistence = blockedBeforeAgentRun !== undefined
            ? recorder.persistBlocked(message)
            : recorder.persistApproved();
        const observedPersistence = canonicalPersistence
            .then(markWhenPersisted)
            .catch((persistError) => {
            log.warn(`failed to persist canonical ${blockedBeforeAgentRun !== undefined ? "blocked " : ""}embedded user turn transcript: ${formatErrorMessage(persistError)}`);
        });
        recorder.markRuntimePersistencePending(observedPersistence);
    };
    const waitForCurrentUserMessagePersistence = async () => {
        if (params.userTurnTranscriptRecorder?.hasRuntimePersistencePending() === true) {
            await params.userTurnTranscriptRecorder.waitForRuntimePersistence();
        }
    };
    return {
        get sessionId() {
            return activeSessionId;
        },
        get sessionFile() {
            return activeSessionFile;
        },
        set sessionFile(value) {
            activeSessionFile = value;
        },
        get sessionTarget() {
            return activeSessionTarget;
        },
        set sessionTarget(value) {
            activeSessionTarget = value;
            sessionTargetAdopted = true;
        },
        get sessionTargetAdopted() {
            return sessionTargetAdopted;
        },
        get committedCompactionSuccessor() {
            return committedCompactionSuccessor;
        },
        // Context engines receive only portable session identity. Keep the admitted
        // writer fact private while carrying it across rebased/adopted targets.
        get sessionWriterFence() {
            return existingWriterFence ?? initialWriter?.committedFence;
        },
        withSessionWriterContext: (run) => initialWriter && !initialWriter.committedFence
            ? withOwnedSessionTranscriptWrites({
                sessionTarget: initialTarget,
                initialWriter,
                withTranscriptWrite: async (write) => await write(),
            }, run)
            : runWithoutOwnedSessionTranscriptWrites(run),
        get activePrompt() {
            return activePrompt;
        },
        get suppressNextUserMessagePersistence() {
            return suppressNextUserMessagePersistence;
        },
        set suppressNextUserMessagePersistence(value) {
            suppressNextUserMessagePersistence = value;
        },
        adoptSessionId,
        capturePreparedCompactionTarget,
        recordCommittedCompactionSuccessor,
        notifyCompactionSessionAdopted,
        activateInternalPrompt,
        markOwnedTranscriptRetry: () => {
            settleOwnedTranscriptProjection = true;
        },
        settleOwnedTranscriptProjection: async (target, abortSignal) => {
            const sessionId = target?.sessionId ?? activeSessionId;
            if (settleOwnedTranscriptProjection && target && sessionId) {
                settleOwnedTranscriptProjection = false;
                const { waitForSessionTranscriptProjection } = await import("../../../config/sessions/session-transcript-reconcile.js");
                await waitForSessionTranscriptProjection({ ...target, sessionId }, abortSignal);
            }
        },
        continueFromCurrentTranscript: () => {
            activateInternalPrompt(MID_TURN_PRECHECK_CONTINUATION_PROMPT);
        },
        onUserMessagePersisted,
        waitForCurrentUserMessagePersistence,
        prepareCompactedTranscriptRetry: async (assertActive) => {
            await waitForCurrentUserMessagePersistence();
            assertActive();
            settleOwnedTranscriptProjection = true;
            if (activePrompt.internal) {
                suppressNextUserMessagePersistence = activePrompt.persisted;
            }
            else if (activePrompt.persisted) {
                activateInternalPrompt(MID_TURN_PRECHECK_CONTINUATION_PROMPT);
            }
        },
    };
}
