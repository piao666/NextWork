const RESTART_RECOVERY_EXECUTION_START_TIMEOUT_MS = 10000;
const RESTART_RECOVERY_ABORT_TIMEOUT_MS = 2000;
export async function dispatchRestartRecoveryUntilStarted(params) {
    let dispatchAccepted = false;
    let executionStarted = false;
    let executionStartTimedOut = false;
    let preStartAbortAttempted = false;
    let preStartAbortConfirmed = false;
    let preStartAbort;
    const observe = () => ({
        dispatchAccepted,
        executionStarted,
        preStartAbortAttempted,
        preStartAbortConfirmed,
    });
    let resolveExecutionStarted;
    const executionStartedPromise = new Promise((resolve) => {
        resolveExecutionStarted = resolve;
    });
    const executionStartAbort = new AbortController();
    const abortBeforeStart = () => {
        if (!dispatchAccepted || executionStarted) {
            return Promise.resolve();
        }
        return (preStartAbort ??= (async () => {
            preStartAbortAttempted = true;
            const aborted = await params.gatewayRuntime.abortAgent({
                agentId: params.agentId,
                runId: params.recoveryRunId,
                sessionKey: params.sessionKey,
            }, RESTART_RECOVERY_ABORT_TIMEOUT_MS);
            preStartAbortConfirmed = aborted.aborted === true;
        })());
    };
    let resolveExecutionStartTimeout;
    const executionStartTimeoutPromise = new Promise((resolve) => {
        resolveExecutionStartTimeout = resolve;
    });
    let executionStartTimer;
    const clearExecutionStartTimer = () => {
        if (executionStartTimer) {
            clearTimeout(executionStartTimer);
            executionStartTimer = undefined;
        }
    };
    executionStartTimer = setTimeout(() => {
        if (!executionStarted) {
            executionStartTimedOut = true;
            const error = new Error("restart recovery execution start timeout");
            void abortBeforeStart()
                .catch(() => undefined)
                .then(() => {
                executionStartAbort.abort(error);
                resolveExecutionStartTimeout({ kind: "failed", error, observation: observe() });
            });
        }
    }, RESTART_RECOVERY_EXECUTION_START_TIMEOUT_MS);
    executionStartTimer.unref?.();
    let dispatchPromise;
    try {
        dispatchPromise = params.gatewayRuntime.dispatchAgent(params.agentParams, undefined, {
            expectFinal: true,
            onAccepted: () => {
                dispatchAccepted = true;
                if (executionStartTimedOut) {
                    void abortBeforeStart().catch(() => undefined);
                }
            },
            onExecutionStarted: () => {
                if (executionStartTimedOut) {
                    return;
                }
                executionStarted = true;
                clearExecutionStartTimer();
                resolveExecutionStarted();
            },
            onSignalAbort: abortBeforeStart,
            signal: executionStartAbort.signal,
        });
    }
    catch (error) {
        clearExecutionStartTimer();
        return { kind: "failed", error, observation: observe() };
    }
    const terminalDispatchOutcome = dispatchPromise.then((result) => {
        if (result.status === "in_flight") {
            // Cached acceptance is still queued work. Keep its exact claim under the
            // same start deadline as a newly accepted run.
            dispatchAccepted = true;
            return executionStartTimeoutPromise;
        }
        clearExecutionStartTimer();
        return { kind: "terminal", observation: observe(), result };
    }, (error) => {
        clearExecutionStartTimer();
        return { kind: "failed", error, observation: observe() };
    });
    return await Promise.race([
        terminalDispatchOutcome,
        executionStartTimeoutPromise,
        executionStartedPromise.then(() => ({
            kind: "started",
            observation: observe(),
        })),
    ]);
}
