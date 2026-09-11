export const TIMEOUT_EXIT_CODE = 124;
export function createSanitizedCommandError(result) {
    const code = typeof result.code === "string" ? result.code : undefined;
    const exitCode = typeof result.exitCode === "number" ? result.exitCode : undefined;
    const signal = typeof result.signal === "string" ? result.signal : undefined;
    const message = result.timedOut
        ? "Command timed out"
        : result.isMaxBuffer
            ? "Command output exceeded its capture limit"
            : result.isCanceled
                ? "Command was canceled"
                : result.isTerminated
                    ? `Command was terminated${signal ? ` by ${signal}` : ""}`
                    : exitCode !== undefined && exitCode !== 0
                        ? `Command exited with code ${exitCode}`
                        : `Command failed during launch or output capture${code ? ` (${code})` : ""}`;
    return Object.assign(new Error(message), {
        ...(code ? { code } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
        ...(signal ? { signal } : {}),
    });
}
export function isPlainCommandExitFailure(result) {
    return (result.failed &&
        typeof result.exitCode === "number" &&
        result.exitCode !== 0 &&
        result.signal === undefined &&
        result.cause === undefined &&
        !result.timedOut &&
        !result.isCanceled &&
        !result.isMaxBuffer &&
        !result.isTerminated);
}
export function isPlainCommandSignalFailure(result) {
    return (result.failed &&
        result.exitCode === undefined &&
        typeof result.signal === "string" &&
        result.cause === undefined &&
        !result.timedOut &&
        !result.isCanceled &&
        !result.isMaxBuffer &&
        result.isTerminated === true);
}
export function resolveProcessExitCode(params) {
    return (params.explicitCode ??
        params.childExitCode ??
        (params.usesWindowsExitCodeShim &&
            params.resolvedSignal == null &&
            !params.timedOut &&
            !params.noOutputTimedOut &&
            !params.killIssuedByTimeout &&
            !params.killIssuedByAbort
            ? 0
            : null));
}
