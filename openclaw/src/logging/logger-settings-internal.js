let resolveLoggerFileTarget;
export function setLoggerFileTargetResolver(resolver) {
    resolveLoggerFileTarget = resolver;
}
export function getResolvedLoggerFileTarget() {
    if (!resolveLoggerFileTarget) {
        throw new Error("Logger file target resolver is not initialized");
    }
    return resolveLoggerFileTarget();
}
