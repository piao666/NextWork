import { createCliFailoverError } from "./exit-error.js";
export function resolveCliNoOutputTimeoutDecision(params) {
    const outstandingWork = params.cliTimeout.activeToolCount > 0 || params.cliTimeout.backgroundTaskCount > 0;
    // Live-only: tracked work may extend the watchdog; spawn has already terminated its child.
    const deferMs = outstandingWork && params.outstandingWorkGraceMs !== undefined
        ? Math.max(params.timeoutMs, params.outstandingWorkGraceMs) - params.quietDurationMs
        : undefined;
    // Live-only: resume control traffic is distinguishable from replay-unsafe substantive output.
    const retryableResumeStall = params.allowResumeControlOnlyRetry === true &&
        params.useResume &&
        !params.hasOutputText &&
        !params.hasReplayUnsafeActivity &&
        !outstandingWork;
    const retryable = (!params.cliTimeout.observedActivity && !params.hasOutputText) || retryableResumeStall;
    return {
        ...(deferMs !== undefined && deferMs > 0 ? { deferMs } : {}),
        error: createCliTimeoutError(params.context, params.cliTimeout, retryable ? "cli_no_output_timeout" : undefined),
    };
}
export function createCliTimeoutError(context, cliTimeout, code) {
    return createCliFailoverError(cliTimeout.mode === "no-output"
        ? `CLI produced no output for ${cliTimeout.timeoutSeconds}s and was terminated.`
        : `CLI exceeded timeout (${cliTimeout.timeoutSeconds}s) and was terminated.`, "timeout", context, { code, cliTimeout });
}
