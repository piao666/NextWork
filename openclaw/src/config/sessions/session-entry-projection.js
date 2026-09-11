export const SESSION_ENTRY_PRIVATE_CLEAR_PATCH = {
    activeWriterRunId: undefined,
    lastRunId: undefined,
    lifecycleRunId: undefined,
    mainRestartRecovery: undefined,
    pendingProjectGitUrl: undefined,
    pendingWorktree: undefined,
    sessionDiffBaselineCapture: undefined,
};
const PRIVATE_SESSION_ENTRY_KEYS = [
    "activeWriterRunId",
    "lastRunId",
    "lifecycleRunId",
    "mainRestartRecovery",
    "pendingProjectGitUrl",
    "pendingWorktree",
    "sessionDiffBaselineCapture",
];
function projectPublicModelFallback(fallback) {
    if (!fallback) {
        return undefined;
    }
    const { prevThinkingLevelSelection: _privateSelection, ...publicFallback } = fallback;
    return publicFallback;
}
function stripPrivateSessionEntryFields(entry) {
    const projected = { ...entry };
    for (const key of PRIVATE_SESSION_ENTRY_KEYS) {
        delete projected[key];
    }
    delete projected.thinkingLevelSelection;
    const modelFallback = projectPublicModelFallback(entry.modelFallback);
    if (modelFallback) {
        projected.modelFallback = modelFallback;
    }
    else {
        delete projected.modelFallback;
    }
    return projected;
}
export function projectPublicSessionEntry(entry) {
    return stripPrivateSessionEntryFields(entry);
}
export function projectPublicSessionEntryPatch(patch) {
    return stripPrivateSessionEntryFields(patch);
}
