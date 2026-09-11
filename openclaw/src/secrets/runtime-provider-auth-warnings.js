function isProviderAuthRuntimeWarning(warning) {
    return warning.path.startsWith("models.providers.") || warning.path.includes(".auth-profiles.");
}
export function mergeProviderAuthRuntimeWarnings(activeWarnings, candidateWarnings) {
    return [
        ...activeWarnings.filter((warning) => !isProviderAuthRuntimeWarning(warning)),
        ...candidateWarnings.filter(isProviderAuthRuntimeWarning),
    ];
}
