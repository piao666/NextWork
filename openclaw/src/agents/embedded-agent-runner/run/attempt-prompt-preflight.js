/**
 * Reports prompt pressure and owns explicit mid-turn recovery routing.
 */
import { CompactionReplayRefreshRequiredError } from "@openclaw/ai/transports";
import { sanitizeCompactionReplayMessages } from "../../compaction-replay.js";
import { DEFAULT_CONTEXT_TOKENS } from "../../defaults.js";
import { log } from "../logger.js";
import { resolveLiveToolResultMaxChars, truncateOversizedToolResultsInSessionManager, } from "../tool-result-truncation.js";
import { normalizeMessagesForLlmBoundary } from "./attempt-llm-boundary.js";
import { resolveAttemptStreamAuthProfileId } from "./attempt-run-decisions.js";
import { PREEMPTIVE_OVERFLOW_ERROR_TEXT, buildPrePromptContextBudgetStatus, formatPrePromptPrecheckLog, shouldPreemptivelyCompactBeforePrompt, } from "./preemptive-compaction.js";
// Carries the measured prompt budget into the outer recovery loop. The synthetic
// precheck error is only a routing signal, so compaction engines need these
// fields to compact against the prompt OpenClaw actually rendered.
function buildPreflightRecoveryBudgetSnapshot(snapshot) {
    return {
        estimatedPromptTokens: snapshot.estimatedPromptTokens,
        promptBudgetBeforeReserve: snapshot.promptBudgetBeforeReserve,
        overflowTokens: snapshot.overflowTokens,
    };
}
export function handleEmbeddedAttemptMidTurnPrecheck(input) {
    const { attempt, request } = input;
    const logMidTurnPrecheck = (route, extra) => {
        log.warn(`[context-overflow-midturn-precheck] sessionKey=${attempt.sessionKey ?? attempt.sessionId} ` +
            `provider=${attempt.provider}/${attempt.modelId} route=${route} ` +
            `estimatedPromptTokens=${request.estimatedPromptTokens} ` +
            `promptBudgetBeforeReserve=${request.promptBudgetBeforeReserve} ` +
            `overflowTokens=${request.overflowTokens} ` +
            `toolResultReducibleChars=${request.toolResultReducibleChars} ` +
            `effectiveReserveTokens=${request.effectiveReserveTokens} ` +
            `prePromptMessageCount=${input.prePromptMessageCount} ` +
            (extra ? `${extra} ` : "") +
            `sessionFile=${attempt.sessionFile}`);
    };
    if (request.route === "truncate_tool_results_only") {
        const contextTokenBudget = attempt.contextTokenBudget ?? DEFAULT_CONTEXT_TOKENS;
        const toolResultMaxChars = resolveLiveToolResultMaxChars({
            contextWindowTokens: contextTokenBudget,
        });
        const truncationResult = truncateOversizedToolResultsInSessionManager({
            sessionManager: input.sessionManager,
            contextWindowTokens: contextTokenBudget,
            maxCharsOverride: toolResultMaxChars,
            sessionFile: attempt.sessionFile,
            sessionId: attempt.sessionId,
            sessionKey: attempt.sessionKey,
            agentId: input.sessionAgentId,
        });
        if (truncationResult.truncated) {
            const preflightRecovery = {
                route: "truncate_tool_results_only",
                source: "mid-turn",
                ...buildPreflightRecoveryBudgetSnapshot(request),
                handled: true,
                truncatedCount: truncationResult.truncatedCount,
            };
            input.replaceSessionMessages(sanitizeCompactionReplayMessages(input.sessionManager.buildSessionContext().messages));
            logMidTurnPrecheck(request.route, `handled=true truncatedCount=${truncationResult.truncatedCount}`);
            return { preflightRecovery };
        }
        if (truncationResult.reason === "no oversized or aggregate tool results") {
            const preflightRecovery = {
                route: "truncate_tool_results_only",
                source: "mid-turn",
                ...buildPreflightRecoveryBudgetSnapshot(request),
                handled: true,
                truncatedCount: 0,
            };
            // The mid-turn estimate sees the in-memory prompt view, while persisted
            // recovery may already have capped the same tool results. Retry without
            // manufacturing compaction when the persisted branch has nothing to trim.
            logMidTurnPrecheck(request.route, `handled=true truncatedCount=0 truncateSkippedReason=${truncationResult.reason}`);
            return { preflightRecovery };
        }
        const preflightRecovery = {
            route: "compact_only",
            source: "mid-turn",
            ...buildPreflightRecoveryBudgetSnapshot(request),
        };
        logMidTurnPrecheck("compact_only", `truncateFallbackReason=${truncationResult.reason ?? "unknown"}`);
        return {
            preflightRecovery,
            promptError: new Error(PREEMPTIVE_OVERFLOW_ERROR_TEXT),
        };
    }
    const preflightRecovery = {
        route: request.route,
        source: "mid-turn",
        ...buildPreflightRecoveryBudgetSnapshot(request),
    };
    logMidTurnPrecheck(request.route);
    return {
        preflightRecovery,
        promptError: new Error(PREEMPTIVE_OVERFLOW_ERROR_TEXT),
    };
}
export async function prepareEmbeddedAttemptPromptPreflight(input) {
    const { attempt } = input;
    let contextBudgetStatus = input.state.contextBudgetStatus;
    const { skipPromptSubmission } = input.state;
    const boundaryOptions = input.timezone || !input.includeBoundaryTimestamp
        ? {
            ...(input.timezone ? { timezone: input.timezone } : {}),
            ...(input.includeBoundaryTimestamp ? {} : { includeTimestamp: false }),
        }
        : undefined;
    const unwindowedLlmBoundaryMessagesForPrecheck = input.contextEnginePromptAuthority === "preassembly_may_overflow" &&
        input.unwindowedContextEngineMessagesForPrecheck
        ? normalizeMessagesForLlmBoundary(input.unwindowedContextEngineMessagesForPrecheck, boundaryOptions)
        : undefined;
    let preemptiveCompaction = null;
    if (!skipPromptSubmission) {
        try {
            preemptiveCompaction = shouldPreemptivelyCompactBeforePrompt({
                messages: input.hookMessagesForCurrentPrompt,
                unwindowedMessages: unwindowedLlmBoundaryMessagesForPrecheck,
                systemPrompt: input.systemPrompt,
                prompt: input.promptForPrecheck,
                contextTokenBudget: input.contextTokenBudget,
                reserveTokens: input.reserveTokens,
                toolResultMaxChars: input.toolResultMaxChars,
                replay: {
                    model: attempt.model,
                    sessionId: attempt.sessionId,
                    authProfileId: resolveAttemptStreamAuthProfileId(attempt),
                    enabled: input.compactionReplayEnabled,
                },
            });
        }
        catch (error) {
            if (!(error instanceof CompactionReplayRefreshRequiredError)) {
                throw error;
            }
            return {
                ...input.state,
                promptError: error,
                promptErrorSource: "precheck",
                skipPromptSubmission: true,
            };
        }
    }
    const shouldSkipPrecheck = skipPromptSubmission ||
        (input.contextEngineAssemblySucceeded &&
            input.activeContextEngine?.info.ownsCompaction &&
            input.contextEnginePromptAuthority !== "preassembly_may_overflow" &&
            !preemptiveCompaction?.compactionReplay);
    if (shouldSkipPrecheck && !skipPromptSubmission) {
        log.info(`[context-overflow-precheck] skipped: context engine "${input.activeContextEngine.info.id}" owns compaction`);
    }
    if (shouldSkipPrecheck) {
        preemptiveCompaction = null;
    }
    if (preemptiveCompaction) {
        contextBudgetStatus = buildPrePromptContextBudgetStatus({
            result: preemptiveCompaction,
            provider: attempt.provider,
            modelId: attempt.modelId,
            messageCount: input.sessionMessageCount,
            contextTokenBudget: input.contextTokenBudget,
            reserveTokens: input.reserveTokens,
            ...(attempt.sessionId ? { sessionId: attempt.sessionId } : {}),
            ...(input.contextEnginePromptAuthority === "preassembly_may_overflow" &&
                input.unwindowedContextEngineMessagesForPrecheck
                ? { unwindowedMessageCount: input.unwindowedContextEngineMessagesForPrecheck.length }
                : {}),
        });
        log.debug(formatPrePromptPrecheckLog({
            result: preemptiveCompaction,
            provider: attempt.provider,
            modelId: attempt.modelId,
            messageCount: input.sessionMessageCount,
            contextTokenBudget: input.contextTokenBudget,
            reserveTokens: input.reserveTokens,
            ...(attempt.sessionKey ? { sessionKey: attempt.sessionKey } : {}),
            ...(attempt.sessionId ? { sessionId: attempt.sessionId } : {}),
            ...(input.contextEnginePromptAuthority === "preassembly_may_overflow" &&
                input.unwindowedContextEngineMessagesForPrecheck
                ? { unwindowedMessageCount: input.unwindowedContextEngineMessagesForPrecheck.length }
                : {}),
            ...(attempt.sessionFile ? { sessionFile: attempt.sessionFile } : {}),
        }));
        const checkpointPressure = preemptiveCompaction.compactionReplay;
        if (checkpointPressure && checkpointPressure.route !== "fits") {
            // Only the actual canonical window can require recovery; the raw-history
            // maximum above remains diagnostic even when it exceeds this window.
            return {
                ...input.state,
                contextBudgetStatus,
                preflightRecovery: {
                    route: checkpointPressure.route,
                    ...buildPreflightRecoveryBudgetSnapshot(checkpointPressure),
                },
                promptError: new Error(PREEMPTIVE_OVERFLOW_ERROR_TEXT),
                promptErrorSource: "precheck",
                skipPromptSubmission: true,
            };
        }
        if (preemptiveCompaction.route !== "fits") {
            // This pressure estimate is diagnostic only; it never compacts or discards history.
            // Real compaction runs through explicit preflight or provider-overflow recovery.
            log.info(`[context-pressure-diagnostic] admitted provider attempt for ` +
                `${attempt.provider}/${attempt.modelId} route=${preemptiveCompaction.route} ` +
                `estimatedPromptTokens=${preemptiveCompaction.estimatedPromptTokens} ` +
                `promptBudgetBeforeReserve=${preemptiveCompaction.promptBudgetBeforeReserve}`);
        }
    }
    return { ...input.state, contextBudgetStatus };
}
