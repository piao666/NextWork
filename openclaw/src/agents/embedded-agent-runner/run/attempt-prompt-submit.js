import { ackPendingAgentSteeringItems } from "../../subagents/registry/subagent-registry.js";
import { recordAggregateTruncation } from "../prompt-cache-observability.js";
import { normalizeAssistantReplayContent } from "../replay-history.js";
import { updateActiveEmbeddedRunSnapshot } from "../runs.js";
import { hasSessionUserTurnBeenSent, markSessionUserTurnsSent, } from "../session-prompt-state.js";
import { truncateOversizedToolResultsInMessages } from "../tool-result-truncation.js";
import { snapshotRecentMessages } from "./attempt-context-summary.js";
import { installModelPromptTransform, installRuntimeContextMessageForPrompt, } from "./attempt-llm-boundary.js";
import { isSessionsYieldAbortError, persistSessionsYieldContextMessage, stripSessionsYieldArtifacts, waitForSessionsYieldAbortSettle, } from "./attempt-sessions-yield.js";
import { wrapStreamFnWithMessageTransform } from "./message-transform-stream-wrapper.js";
import { isMidTurnPrecheckSignal } from "./midturn-precheck.js";
export async function submitEmbeddedAttemptPrompt(input) {
    const { activeSession, attempt } = input;
    const userTurnRecorder = attempt.userTurnTranscriptRecorder;
    const persistedUserIdempotencyKey = attempt.skipPreparedUserTurnMessage !== true && userTurnRecorder?.hasPersisted() === true
        ? (userTurnRecorder.getPersistedMessage?.() ?? userTurnRecorder.message)?.idempotencyKey
        : undefined;
    const normalizedReplayMessages = normalizeAssistantReplayContent(activeSession.messages);
    if (normalizedReplayMessages !== activeSession.messages) {
        activeSession.agent.state.messages = normalizedReplayMessages;
    }
    const installProviderPromptHistoryTransform = () => {
        const baseStreamFn = activeSession.agent.streamFn;
        const providerPromptStreamFn = wrapStreamFnWithMessageTransform(baseStreamFn, (messages) => {
            const providerPromptHistoryTruncation = truncateOversizedToolResultsInMessages(messages, input.contextTokenBudget, input.toolResultMaxChars, input.toolResultAggregateMaxChars, input.toolResultPromptProjectionState);
            const providerMessages = providerPromptHistoryTruncation.messages !== messages
                ? providerPromptHistoryTruncation.messages
                : messages;
            if (providerPromptHistoryTruncation.aggregateTruncatedCount > 0) {
                recordAggregateTruncation(attempt);
            }
            // Mark the current turn sent at provider dispatch so late media appends
            // instead of rewriting its prompt-cache slot (#99495).
            markSessionUserTurnsSent(input.sessionPromptState, providerMessages);
            const recorder = attempt.userTurnTranscriptRecorder;
            if (recorder &&
                hasSessionUserTurnBeenSent(input.sessionPromptState, recorder.message) !== false) {
                recorder.markSentToProvider?.();
            }
            return providerMessages;
        });
        activeSession.agent.streamFn = providerPromptStreamFn;
        return () => {
            if (activeSession.agent.streamFn === providerPromptStreamFn) {
                activeSession.agent.streamFn = baseStreamFn;
            }
        };
    };
    input.onFinalPromptText(input.transcriptPrompt);
    input.trajectoryRecorder?.recordEvent("prompt.submitted", {
        prompt: input.modelPrompt,
        systemPrompt: input.systemPrompt,
        messages: activeSession.messages,
        imagesCount: input.images.length,
    });
    updateActiveEmbeddedRunSnapshot(attempt.sessionId, {
        transcriptLeafId: input.transcriptLeafId,
        messages: snapshotRecentMessages(normalizedReplayMessages),
        inFlightPrompt: input.transcriptPrompt,
    });
    let captureCurrentPromptForModel = false;
    const cleanupModelPromptTransform = installModelPromptTransform({
        session: activeSession,
        transcriptPrompt: input.transcriptPrompt,
        modelPrompt: input.modelPrompt,
        prependContext: input.prependContext,
        appendContext: input.appendContext,
        shouldCapturePrompt: () => captureCurrentPromptForModel,
    });
    const armModelPromptTransform = (submitted) => {
        if (submitted) {
            captureCurrentPromptForModel = true;
        }
    };
    const cleanupProviderPromptHistoryTransform = installProviderPromptHistoryTransform();
    try {
        if (input.runtimeOnly) {
            await input.promptActiveSession(input.transcriptPrompt, {
                ...(persistedUserIdempotencyKey ? { persistedUserIdempotencyKey } : {}),
                preflightResult: armModelPromptTransform,
            });
        }
        else {
            const cleanupRuntimeContextMessage = installRuntimeContextMessageForPrompt({
                session: activeSession,
                message: input.runtimeContextMessage,
            });
            try {
                await input.promptActiveSession(input.transcriptPrompt, {
                    ...(input.images.length > 0 ? { images: input.images } : {}),
                    ...(persistedUserIdempotencyKey ? { persistedUserIdempotencyKey } : {}),
                    preflightResult: armModelPromptTransform,
                });
            }
            finally {
                cleanupRuntimeContextMessage();
            }
        }
        if (input.leasedSteering) {
            ackPendingAgentSteeringItems(input.leasedSteering);
            input.onSteeringAcknowledged();
        }
    }
    finally {
        cleanupProviderPromptHistoryTransform();
        cleanupModelPromptTransform();
    }
}
/** Classifies prompt submissions that have no visible current-turn content. */
export function resolvePromptSubmissionSkipReason(params) {
    if (params.prompt.trim().length > 0 || params.imageCount > 0) {
        return null;
    }
    return params.messages.some(hasVisiblePromptHistory)
        ? "blank_user_prompt"
        : "empty_prompt_history_images";
}
function hasVisiblePromptHistory(message) {
    if (!message || typeof message !== "object") {
        return false;
    }
    const record = message;
    if (record.role !== "user" && record.role !== "assistant") {
        return false;
    }
    return hasNonEmptyContent(record.content);
}
function hasNonEmptyContent(content) {
    if (typeof content === "string") {
        return content.trim().length > 0;
    }
    if (Array.isArray(content)) {
        return content.some(hasNonEmptyContent);
    }
    if (!content || typeof content !== "object") {
        return false;
    }
    const record = content;
    return hasNonEmptyContent(record.text) || hasNonEmptyContent(record.content);
}
export async function handleEmbeddedAttemptPromptError(input) {
    input.releaseLeasedSteering(input.error);
    const yieldAborted = input.yieldDetected && isSessionsYieldAbortError(input.error);
    if (yieldAborted) {
        // Publish terminal state before fallible recovery so outer cleanup still recognizes the yield.
        input.markYieldAborted();
        await waitForSessionsYieldAbortSettle({
            settlePromise: input.yieldAbortSettled,
            runId: input.attempt.runId,
            sessionId: input.attempt.sessionId,
        });
        await input.withOwnedTranscriptWrite(async () => {
            stripSessionsYieldArtifacts(input.activeSession);
            if (input.yieldMessage) {
                await persistSessionsYieldContextMessage(input.activeSession, input.yieldMessage);
            }
        });
        return {};
    }
    if (isMidTurnPrecheckSignal(input.error)) {
        const request = input.error.request;
        await input.withOwnedTranscriptWrite(() => {
            input.handleMidTurnPrecheckRequest(request);
        });
        return {};
    }
    return {
        promptFailure: {
            error: input.error,
            source: "prompt",
        },
    };
}
