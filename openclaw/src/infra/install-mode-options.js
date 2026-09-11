/** Resolves shared install/update mode options with a required logger fallback. */
export function resolveInstallModeOptions(params, defaultLogger) {
    return {
        logger: params.logger ?? defaultLogger,
        mode: params.mode ?? "install",
        dryRun: params.dryRun ?? false,
    };
}
/** Resolves install/update mode options plus an operation timeout default. */
export function resolveTimedInstallModeOptions(params, defaultLogger, defaultTimeoutMs = 120000) {
    return {
        ...resolveInstallModeOptions(params, defaultLogger),
        timeoutMs: params.timeoutMs ?? defaultTimeoutMs,
    };
}
