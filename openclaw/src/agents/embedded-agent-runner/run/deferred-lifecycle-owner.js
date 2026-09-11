import { formatErrorMessage } from "../../../infra/errors.js";
import { createAgentRunRestartAbortError, createAgentRunSupersededAbortError, } from "../../run-termination.js";
import { log } from "../logger.js";
import { clearActiveEmbeddedRun, setActiveEmbeddedRun } from "../runs.js";
import { flushEmbeddedAttemptTrajectoryRecorder } from "./attempt-trajectory-flush.js";
export function createEmbeddedAttemptDeferredLifecycleOwner(params) {
    let state = "pending";
    let sessionEndData;
    const releaseActiveRun = () => {
        try {
            params.clearActiveRun();
        }
        catch (error) {
            log.error(`CRITICAL: deferred active run cleanup failed, possible resource leak: ` +
                `runId=${params.runId} ${formatErrorMessage(error)}`);
        }
    };
    return {
        recordSessionEnd: (data) => {
            if (state === "pending") {
                sessionEndData = data;
            }
        },
        discard: () => {
            if (state !== "pending") {
                return;
            }
            state = "discarded";
            releaseActiveRun();
        },
        complete: async () => {
            if (state !== "pending") {
                return;
            }
            state = "completed";
            try {
                if (params.trajectoryRecorder && sessionEndData) {
                    params.trajectoryRecorder.recordEvent("session.ended", sessionEndData);
                    await flushEmbeddedAttemptTrajectoryRecorder({
                        runId: params.runId,
                        sessionId: params.sessionId,
                        trajectoryRecorder: params.trajectoryRecorder,
                        log,
                    });
                }
            }
            finally {
                releaseActiveRun();
            }
        },
    };
}
export function createDeferredEmbeddedRunLifecycleManager(params) {
    const controller = new AbortController();
    const signal = params.abortSignal
        ? AbortSignal.any([params.abortSignal, controller.signal])
        : controller.signal;
    let current;
    const abort = (reason) => {
        if (controller.signal.aborted) {
            return;
        }
        controller.abort(reason === "restart"
            ? createAgentRunRestartAbortError()
            : reason === "superseded"
                ? createAgentRunSupersededAbortError()
                : undefined);
    };
    const cliOwner = {
        kind: "embedded",
        runId: params.runId,
        queueMessage: async () => {
            throw new Error("active run is switching runtimes");
        },
        isStreaming: () => false,
        isStopped: () => signal.aborted,
        isAborted: () => signal.aborted,
        isAbortable: () => !signal.aborted,
        isCompacting: () => false,
        cancel: abort,
        abort,
    };
    const clearCliOwner = () => {
        clearActiveEmbeddedRun(params.sessionId, cliOwner, params.sessionKey, params.sessionFile);
    };
    return {
        signal,
        abort,
        adopt: (owner) => {
            const previous = current;
            current = owner;
            previous?.discard();
        },
        handoffToCli: () => {
            setActiveEmbeddedRun(params.sessionId, cliOwner, params.sessionKey, params.sessionFile);
            const previous = current;
            current = undefined;
            previous?.discard();
        },
        complete: async () => {
            const owner = current;
            current = undefined;
            try {
                await owner?.complete();
            }
            finally {
                clearCliOwner();
            }
        },
    };
}
