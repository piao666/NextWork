/** Runs prompt assembly, admission, submission, and prompt-local recovery. */
import { formatErrorMessage } from "../../../infra/errors.js";
import { buildHeartbeatOutcomeContext, claimHeartbeatOutcomeForRun, } from "../../../infra/heartbeat-outcome-store.js";
import { releasePendingAgentSteeringItems } from "../../subagents/registry/subagent-registry.js";
import { prepareGooglePromptCacheStreamFn } from "../google-prompt-cache.js";
import { log } from "../logger.js";
import { resolveEmbeddedAgentApiKey } from "../stream-resolution.js";
import { runEmbeddedAttemptBeforeAgentRun } from "./attempt-before-agent-run.js";
import { prepareEmbeddedAttemptPromptAssembly, prepareEmbeddedAttemptPromptContext, } from "./attempt-prompt-build.js";
import { handleEmbeddedAttemptMidTurnPrecheck, prepareEmbeddedAttemptPromptPreflight, } from "./attempt-prompt-preflight.js";
import { handleEmbeddedAttemptPromptError, submitEmbeddedAttemptPrompt, } from "./attempt-prompt-submit.js";
import { applyPromptBuildToolsAllow, observeEmbeddedAttemptPrompt, } from "./attempt-prompt-support.js";
import { removeTrailingMidTurnPrecheckAssistantError } from "./attempt-transcript-helpers.js";
import { prepareEmbeddedAttemptPromptExecution } from "./prompt-image-preparation.js";
export async function runEmbeddedAttemptPromptPhase(input) {
    const { activeSession, attempt, sessionManager } = input;
    let skipPromptSubmission = false;
    let leasedSteering;
    const patchState = (patch) => {
        input.lifecycle.writeState({ ...input.lifecycle.readState(), ...patch });
    };
    const publishDispatchState = (state) => {
        const { skipPromptSubmission: nextSkipPromptSubmission, ...phaseState } = state;
        skipPromptSubmission = nextSkipPromptSubmission;
        input.lifecycle.writeState(phaseState);
    };
    const releaseLeasedSteering = (error) => {
        if (!leasedSteering) {
            return;
        }
        releasePendingAgentSteeringItems({
            runIds: leasedSteering.runIds,
            leaseId: leasedSteering.leaseId,
            error: error ? formatErrorMessage(error) : undefined,
        });
        leasedSteering = undefined;
    };
    const handleMidTurnPrecheckRequest = (request) => {
        const outcome = handleEmbeddedAttemptMidTurnPrecheck({
            attempt,
            request,
            sessionAgentId: input.context.sessionAgentId,
            sessionManager,
            prePromptMessageCount: input.lifecycle.getPrePromptMessageCount(),
            replaceSessionMessages: (messages) => {
                activeSession.agent.state.messages = messages;
            },
        });
        patchState({
            preflightRecovery: outcome.preflightRecovery,
            ...(outcome.promptError
                ? { promptError: outcome.promptError, promptErrorSource: "precheck" }
                : {}),
        });
    };
    const promptStartedAt = Date.now();
    if (input.emptyExplicitToolAllowlistError) {
        patchState({
            promptError: input.emptyExplicitToolAllowlistError,
            promptErrorSource: "precheck",
        });
        skipPromptSubmission = true;
        log.warn(`[tools] ${input.emptyExplicitToolAllowlistError.message}`);
    }
    let promptToolSurface;
    const promptAssembly = await prepareEmbeddedAttemptPromptAssembly({
        attempt,
        activeSession,
        sessionManager,
        ...input.assembly,
        applyPromptBuildToolsAllow: (toolsAllow) => {
            promptToolSurface = applyPromptBuildToolsAllow({
                session: activeSession,
                toolsAllow,
                baseline: input.toolPolicy.baseline,
                effectiveTools: input.toolPolicy.effectiveTools,
                uncompactedEffectiveTools: input.toolPolicy.uncompactedEffectiveTools,
                tools: input.toolPolicy.tools,
                catalogRef: input.toolPolicy.toolSearchCatalogRef,
                codeModeControlsEnabled: input.toolPolicy.codeModeControlsEnabled,
                coreReadAuthorized: input.toolPolicy.coreReadAuthorized,
                forceToolNames: input.toolPolicy.forceToolNames,
            });
            input.lifecycle.setCodeModeReconciliationReadAuthorized(promptToolSurface.coreReadAuthorized);
            return promptToolSurface.activeToolNames;
        },
        setLeasedSteering: (lease) => {
            leasedSteering = lease;
        },
    });
    const { hookCtx, promptBuildPrependContext, promptBuildAppendContext, transcriptLeafId } = promptAssembly;
    leasedSteering = promptAssembly.leasedSteering ?? leasedSteering;
    input.lifecycle.setPromptCacheChangesForTurn(promptAssembly.promptCacheChangesForTurn);
    try {
        const canClaimHeartbeatOutcome = attempt.trigger === "user" && attempt.sessionPersistence !== "detached";
        const heartbeatOutcomeContext = canClaimHeartbeatOutcome && attempt.sessionKey
            ? buildHeartbeatOutcomeContext(claimHeartbeatOutcomeForRun({
                agentId: input.context.sessionAgentId,
                sessionKey: attempt.sessionKey,
                storePath: attempt.sessionTarget?.storePath,
                runId: attempt.runId,
            }))
            : undefined;
        const promptContext = prepareEmbeddedAttemptPromptContext({
            attempt,
            ...(heartbeatOutcomeContext ? { heartbeatOutcomeContext } : {}),
            messages: activeSession.messages,
            prompt: promptAssembly,
            replaceSessionMessages: (messages) => {
                activeSession.agent.state.messages = messages;
            },
            ...input.context,
        });
        const { hookMessagesForCurrentPrompt, promptForModel, systemPromptForHook } = promptContext;
        input.lifecycle.setPrePromptMessageCount(promptContext.prePromptMessageCount);
        input.lifecycle.setCurrentUserTimestampOverride(promptContext.currentUserTimestampOverride);
        const beforeAgentRunOutcome = attempt.operation === "settled-tool-finalization"
            ? undefined
            : await runEmbeddedAttemptBeforeAgentRun({
                attempt,
                activeSession,
                hookContext: hookCtx,
                hookMessages: hookMessagesForCurrentPrompt,
                hookRunner: input.assembly.hookRunner,
                modelPrompt: promptForModel,
                sessionManager,
                systemPrompt: systemPromptForHook,
                withOwnedTranscriptWrite: input.withOwnedTranscriptWrite,
            });
        if (beforeAgentRunOutcome) {
            input.lifecycle.markBeforeAgentRunBlocked(beforeAgentRunOutcome);
            patchState({
                promptError: beforeAgentRunOutcome.promptError,
                promptErrorSource: "hook:before_agent_run",
            });
            skipPromptSubmission = true;
        }
        if (!skipPromptSubmission) {
            const { resolvedApiKey } = attempt;
            const googlePromptCacheStreamFn = await prepareGooglePromptCacheStreamFn({
                apiKey: await resolveEmbeddedAgentApiKey({
                    provider: attempt.provider,
                    resolvedApiKey,
                    authStorage: attempt.authStorage,
                }),
                extraParams: input.googlePromptCache.extraParams,
                model: attempt.model,
                modelId: attempt.modelId,
                provider: attempt.provider,
                sessionManager: {
                    appendCustomEntry: async (customType, data) => {
                        await input.withOwnedTranscriptWrite(() => {
                            sessionManager.appendCustomEntry(customType, data);
                        });
                    },
                    getEntries: () => sessionManager.getEntries(),
                },
                signal: input.googlePromptCache.signal,
                streamFn: activeSession.agent.streamFn,
                systemPrompt: input.assembly.systemPromptText,
            });
            if (googlePromptCacheStreamFn) {
                activeSession.agent.streamFn = googlePromptCacheStreamFn;
            }
        }
        const imageResult = await prepareEmbeddedAttemptPromptExecution({
            ...input.execution,
            attempt,
            prompt: promptContext.promptSubmission.prompt,
            skipPromptSubmission,
        });
        const reserveTokens = input.getCompactionReserveTokens();
        let state = {
            ...input.lifecycle.readState(),
            skipPromptSubmission: observeEmbeddedAttemptPrompt({
                ...input.observation,
                ...(promptToolSurface
                    ? {
                        effectiveTools: promptToolSurface.effectiveTools,
                        tools: promptToolSurface.tools,
                        uncompactedEffectiveTools: promptToolSurface.uncompactedEffectiveTools,
                    }
                    : {}),
                attempt,
                contextTokenBudget: promptContext.contextTokenBudget,
                effectivePrompt: promptContext.effectivePrompt,
                hookMessagesForCurrentPrompt: promptContext.hookMessagesForCurrentPrompt,
                imageCount: imageResult.images.length,
                llmBoundaryPromptForPrecheck: promptContext.llmBoundaryPromptForPrecheck,
                promptForModel: promptContext.promptForModel,
                promptSubmissionRuntimeOnly: promptContext.promptSubmission.runtimeOnly,
                reserveTokens,
                sessionMessages: activeSession.messages,
                skipPromptSubmission,
                systemPromptForHook: promptContext.systemPromptForHook,
                transcriptLeafId,
            }).skipPromptSubmission,
        };
        // Publish each admission transition before the next fallible phase so outer cleanup sees it.
        publishDispatchState(state);
        const { activeContextEngine, ...preflight } = input.preflight;
        state = await prepareEmbeddedAttemptPromptPreflight({
            ...preflight,
            attempt,
            ...(activeContextEngine ? { activeContextEngine } : {}),
            contextTokenBudget: promptContext.contextTokenBudget,
            hookMessagesForCurrentPrompt: promptContext.hookMessagesForCurrentPrompt,
            promptForPrecheck: promptContext.llmBoundaryPromptForPrecheck,
            reserveTokens,
            sessionMessageCount: activeSession.messages.length,
            state,
            systemPrompt: promptContext.systemPromptForHook,
            toolResultMaxChars: promptContext.promptToolResultMaxChars,
        });
        publishDispatchState(state);
        if (!state.skipPromptSubmission) {
            await submitEmbeddedAttemptPrompt({
                ...(promptBuildAppendContext ? { appendContext: promptBuildAppendContext } : {}),
                attempt,
                activeSession,
                contextTokenBudget: promptContext.contextTokenBudget,
                images: imageResult.images,
                ...(leasedSteering ? { leasedSteering } : {}),
                modelPrompt: promptContext.promptForModel,
                onFinalPromptText: input.lifecycle.setFinalPromptText,
                onSteeringAcknowledged: () => {
                    leasedSteering = undefined;
                },
                ...(promptBuildPrependContext ? { prependContext: promptBuildPrependContext } : {}),
                ...(promptContext.runtimeContextMessageForCurrentTurn
                    ? { runtimeContextMessage: promptContext.runtimeContextMessageForCurrentTurn }
                    : {}),
                runtimeOnly: promptContext.promptSubmission.runtimeOnly === true,
                systemPrompt: promptContext.systemPromptForHook,
                toolResultAggregateMaxChars: promptContext.promptToolResultAggregateMaxChars,
                toolResultMaxChars: promptContext.promptToolResultMaxChars,
                transcriptLeafId,
                transcriptPrompt: promptContext.promptForSession,
                ...input.submission,
            });
        }
        else {
            releaseLeasedSteering(state.promptError ?? "prompt submission skipped");
        }
        publishDispatchState(state);
    }
    catch (error) {
        const promptErrorOutcome = await handleEmbeddedAttemptPromptError({
            activeSession,
            attempt,
            error,
            handleMidTurnPrecheckRequest,
            markYieldAborted: input.lifecycle.markYieldAborted,
            releaseLeasedSteering,
            withOwnedTranscriptWrite: input.withOwnedTranscriptWrite,
            ...input.lifecycle.readYieldState(),
        });
        // The timeout owner records its terminal before aborting the prompt. That
        // abort is not a provider failure and must leave timeout salvage eligible.
        if (promptErrorOutcome.promptFailure &&
            !input.lifecycle.isRunBudgetTimeoutAbort(promptErrorOutcome.promptFailure.error)) {
            patchState({
                promptError: promptErrorOutcome.promptFailure.error,
                promptErrorSource: promptErrorOutcome.promptFailure.source,
            });
        }
    }
    finally {
        input.lifecycle.stopAcceptingSteerMessages();
        log.debug(`embedded run prompt end: runId=${attempt.runId} sessionId=${attempt.sessionId} durationMs=${Date.now() - promptStartedAt}`);
    }
    const pendingMidTurnPrecheckRequest = input.lifecycle.takePendingMidTurnPrecheckRequest();
    if (pendingMidTurnPrecheckRequest) {
        await input.withOwnedTranscriptWrite(() => {
            removeTrailingMidTurnPrecheckAssistantError({ activeSession, sessionManager });
            const state = input.lifecycle.readState();
            if (!state.preflightRecovery && state.promptErrorSource !== "precheck") {
                patchState({ promptError: null, promptErrorSource: null });
                handleMidTurnPrecheckRequest(pendingMidTurnPrecheckRequest);
            }
        });
    }
    return { promptStartedAt };
}
