import { MAIN_SESSION_RECOVERY_CLEAR_PATCH } from "../agents/main-session-recovery/main-session-recovery-clear.js";
import { projectPublicSessionEntry, projectPublicSessionEntryPatch, SESSION_ENTRY_PRIVATE_CLEAR_PATCH, } from "../config/sessions/session-entry-projection.js";
export function toSessionAccessScope(params) {
    // Keep plugin-facing options separate from internal accessor-only controls.
    return {
        sessionKey: params.sessionKey,
        ...(params.agentId !== undefined ? { agentId: params.agentId } : {}),
        ...(params.env !== undefined ? { env: params.env } : {}),
        ...(params.hydrateSkillPromptRefs !== undefined
            ? { hydrateSkillPromptRefs: params.hydrateSkillPromptRefs }
            : {}),
        ...(params.readConsistency !== undefined ? { readConsistency: params.readConsistency } : {}),
        ...(params.storePath !== undefined ? { storePath: params.storePath } : {}),
    };
}
export function projectPluginSessionEntry(entry) {
    const publicEntry = projectPublicSessionEntry(entry);
    return {
        ...publicEntry,
        ...(entry.restartRecoveryRuns
            ? { restartRecoveryRuns: entry.restartRecoveryRuns.map((run) => ({ ...run })) }
            : {}),
    };
}
export function projectPluginSessionEntryPatch(patch) {
    return projectPublicSessionEntryPatch(patch);
}
export function projectPluginSessionStore(store) {
    return Object.fromEntries(Object.entries(store).map(([sessionKey, entry]) => [
        sessionKey,
        projectPluginSessionEntry(entry),
    ]));
}
export function generationValidPrivateFieldsForSameSession(existingEntry, nextSessionId, nextLifecycleRevision) {
    if (!existingEntry ||
        existingEntry.sessionId !== nextSessionId ||
        existingEntry.lifecycleRevision !== nextLifecycleRevision) {
        return undefined;
    }
    const state = {
        ...(existingEntry.activeWriterRunId !== undefined
            ? { activeWriterRunId: existingEntry.activeWriterRunId }
            : {}),
        ...(existingEntry.lifecycleRunId !== undefined
            ? { lifecycleRunId: existingEntry.lifecycleRunId }
            : {}),
        ...(existingEntry.pendingProjectGitUrl !== undefined
            ? { pendingProjectGitUrl: existingEntry.pendingProjectGitUrl }
            : {}),
        ...(existingEntry.sessionDiffBaselineCapture
            ? { sessionDiffBaselineCapture: existingEntry.sessionDiffBaselineCapture }
            : {}),
        ...(existingEntry.mainRestartRecovery
            ? {
                abortedLastRun: existingEntry.abortedLastRun,
                restartRecoveryRuns: existingEntry.restartRecoveryRuns,
                mainRestartRecovery: existingEntry.mainRestartRecovery,
            }
            : {}),
    };
    return Object.keys(state).length > 0 ? state : undefined;
}
export function clearGenerationPrivateFieldsForRotatedSessionPatch(existingEntry, publicPatch) {
    return (Object.hasOwn(publicPatch, "sessionId") &&
        publicPatch.sessionId !== existingEntry.sessionId) ||
        (Object.hasOwn(publicPatch, "lifecycleRevision") &&
            publicPatch.lifecycleRevision !== existingEntry.lifecycleRevision)
        ? {
            ...publicPatch,
            ...SESSION_ENTRY_PRIVATE_CLEAR_PATCH,
            ...MAIN_SESSION_RECOVERY_CLEAR_PATCH,
        }
        : publicPatch;
}
export function reconcilePluginSessionStore(params) {
    for (const sessionKey of Object.keys(params.internalStore)) {
        if (!Object.hasOwn(params.publicStore, sessionKey)) {
            delete params.internalStore[sessionKey];
        }
    }
    for (const [sessionKey, publicEntry] of Object.entries(params.publicStore)) {
        const projectedEntry = projectPluginSessionEntry(publicEntry);
        const existingEntry = params.internalStore[sessionKey];
        const existingPrivateFields = generationValidPrivateFieldsForSameSession(existingEntry, projectedEntry.sessionId, projectedEntry.lifecycleRevision);
        const generationRotated = existingEntry &&
            (existingEntry.sessionId !== projectedEntry.sessionId ||
                existingEntry.lifecycleRevision !== projectedEntry.lifecycleRevision);
        params.internalStore[sessionKey] = generationRotated
            ? {
                ...projectedEntry,
                ...SESSION_ENTRY_PRIVATE_CLEAR_PATCH,
                ...MAIN_SESSION_RECOVERY_CLEAR_PATCH,
            }
            : existingPrivateFields
                ? { ...projectedEntry, ...existingPrivateFields }
                : projectedEntry;
    }
}
