/**
 * Tracks prompt and abort settlement, then finalizes session-owned resources.
 * It may assume the active session and transcript lifecycle are established.
 */
import { formatErrorMessage, toErrorObject } from "../../../infra/errors.js";
import { clearToolSearchCatalog } from "../../tool-search.js";
import { log } from "../logger.js";
import { flushPendingToolResultsAfterIdle } from "../wait-for-idle-before-flush.js";
import { cleanupEmbeddedAttemptResources } from "./attempt-subscription-cleanup.js";
import { flushEmbeddedAttemptTrajectoryRecorder } from "./attempt-trajectory-flush.js";
/** Tracks native prompt and abort settlement through attempt cleanup. */
export function createEmbeddedAttemptSessionSettleTracker(activeSession) {
    const inFlightPromptSettlePromises = new Set();
    const inFlightAbortSettlePromises = new Set();
    const trackSettlePromise = (promises, promise) => {
        promises.add(promise);
        void promise.then(() => {
            promises.delete(promise);
        }, () => {
            promises.delete(promise);
        });
        return promise;
    };
    const trackPromptSettlePromise = (promise) => trackSettlePromise(inFlightPromptSettlePromises, promise);
    const abortActiveSession = (reason) => trackSettlePromise(inFlightAbortSettlePromises, Promise.resolve(activeSession.abort(reason)));
    const buildAbortSettlePromise = () => {
        const promises = [...inFlightPromptSettlePromises, ...inFlightAbortSettlePromises];
        return promises.length === 0 ? null : Promise.allSettled(promises).then(() => undefined);
    };
    return {
        abortActiveSession,
        buildAbortSettlePromise,
        trackPromptSettlePromise,
    };
}
export async function cleanupEmbeddedAttemptSessionPhase(input) {
    const { attempt } = input;
    const initialState = input.readState();
    if (input.trajectoryRecorder && !input.trajectoryEndRecorded) {
        const sessionEndData = {
            status: initialState.promptError
                ? "error"
                : initialState.aborted || initialState.timedOut
                    ? "interrupted"
                    : "cleanup",
            aborted: initialState.aborted,
            externalAbort: initialState.externalAbort,
            timedOut: initialState.timedOut,
            idleTimedOut: initialState.idleTimedOut,
            timedOutDuringCompaction: initialState.timedOutDuringCompaction,
            timedOutDuringToolExecution: initialState.timedOutDuringToolExecution,
            timedOutByRunBudget: initialState.timedOutByRunBudget,
            promptError: initialState.promptError
                ? formatErrorMessage(initialState.promptError)
                : undefined,
        };
        if (input.deferredLifecycleOwner) {
            input.deferredLifecycleOwner.recordSessionEnd(sessionEndData);
        }
        else {
            input.trajectoryRecorder.recordEvent("session.ended", sessionEndData);
        }
    }
    await flushEmbeddedAttemptTrajectoryRecorder({
        runId: attempt.runId,
        sessionId: attempt.sessionId,
        log,
        trajectoryRecorder: input.trajectoryRecorder,
    });
    // Agent retries can report idle before retried tools finish; waiting before
    // the flush prevents synthetic missing-tool results (#8643). Teardown keeps
    // lock release ahead of runtime disposal so the next attempt can recover.
    let cleanupError;
    try {
        clearToolSearchCatalog({
            sessionId: attempt.sessionId,
            sessionKey: input.sandboxSessionKey,
            agentId: input.sessionAgentId,
            runId: attempt.runId,
            catalogRef: input.toolSearchCatalogRef,
        });
        // Abort handling remains armed during cleanup, so reread after trajectory
        // flushing instead of using the state captured at helper entry.
        const cleanupState = input.readState();
        const cleanupAborted = Boolean(attempt.abortSignal?.aborted) ||
            cleanupState.aborted ||
            cleanupState.timedOut ||
            cleanupState.idleTimedOut ||
            cleanupState.timedOutDuringCompaction;
        const cleanupAbortLike = cleanupAborted || input.cleanupYieldAborted;
        await input.transcriptLifecycle.beginCleanup();
        await cleanupEmbeddedAttemptResources({
            removeToolResultContextGuard: input.removeToolResultContextGuard,
            flushPendingToolResultsAfterIdle,
            session: input.session,
            sessionManager: input.sessionManager,
            bundleMcpRuntime: input.bundleMcpRuntime,
            bundleLspRuntime: input.bundleLspRuntime,
            // Aborted runs skip the idle wait so teardown cannot strand the lock.
            aborted: cleanupAbortLike,
            abortSettlePromise: cleanupAborted ? input.buildAbortSettlePromise() : null,
            runId: attempt.runId,
            sessionId: attempt.sessionId,
        });
    }
    catch (err) {
        cleanupError = err;
    }
    finally {
        try {
            await input.transcriptLifecycle.dispose();
        }
        catch (err) {
            cleanupError ??= err;
        }
    }
    const finalState = input.readState();
    const cleanupFailure = cleanupError;
    const beforeAgentRunBlocked = finalState.beforeAgentRunBlockedBy !== undefined;
    const diagnosticTerminalAborted = finalState.aborted || finalState.timedOut || finalState.idleTimedOut;
    input.emitDiagnosticRunCompleted?.(cleanupFailure
        ? "error"
        : beforeAgentRunBlocked
            ? "blocked"
            : finalState.promptError
                ? "error"
                : diagnosticTerminalAborted
                    ? "aborted"
                    : "completed", cleanupFailure ?? finalState.promptError, beforeAgentRunBlocked ? { blockedBy: finalState.beforeAgentRunBlockedBy } : undefined);
    if (!cleanupFailure) {
        return;
    }
    await Promise.reject(toErrorObject(cleanupFailure, "Non-Error rejection"));
}
