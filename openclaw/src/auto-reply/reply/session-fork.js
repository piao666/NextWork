import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import { forkSessionEntryFromParentTarget, forkSessionFromParentTranscript, resolveSessionParentForkDecision, } from "../../config/sessions/session-accessor.js";
import { assertModelSelectionUnlocked, MODEL_SELECTION_LOCKED_PARENT_FORK_MESSAGE, } from "../../sessions/model-overrides.js";
export { MODEL_SELECTION_LOCKED_PARENT_FORK_MESSAGE } from "../../sessions/model-overrides.js";
function resolveParentForkStorePath(params) {
    return (params.storePath ??
        resolveSessionStorePathCore(params.config?.session?.store, { agentId: params.agentId }));
}
export async function resolveParentForkDecision(params) {
    assertModelSelectionUnlocked(params.parentEntry, MODEL_SELECTION_LOCKED_PARENT_FORK_MESSAGE);
    return await resolveSessionParentForkDecision({
        parentEntry: params.parentEntry,
        storePath: resolveParentForkStorePath(params),
    });
}
export async function forkSessionFromParent(params) {
    // Keep direct callers fail-closed even if they skipped the normal decision step.
    assertModelSelectionUnlocked(params.parentEntry, MODEL_SELECTION_LOCKED_PARENT_FORK_MESSAGE);
    const storePath = resolveParentForkStorePath(params);
    const fork = await forkSessionFromParentTranscript({
        agentId: params.agentId,
        ...(params.commitGuard ? { commitGuard: params.commitGuard } : {}),
        parentEntry: params.parentEntry,
        parentSessionKey: params.parentSessionKey,
        sessionKey: params.sessionKey,
        storePath,
        ...(params.forkFrom ? { forkFrom: params.forkFrom } : {}),
        ...(params.targetStorePath ? { targetStorePath: params.targetStorePath } : {}),
    });
    return fork.status === "created" ? fork.transcript : null;
}
export async function forkSessionFromParentWithDecision(params) {
    assertModelSelectionUnlocked(params.parentEntry, MODEL_SELECTION_LOCKED_PARENT_FORK_MESSAGE);
    return await forkSessionFromParentTranscript({
        agentId: params.agentId,
        ...(params.commitGuard ? { commitGuard: params.commitGuard } : {}),
        enforceTokenLimit: true,
        ...(params.maxTokens ? { maxTokens: params.maxTokens } : {}),
        parentEntry: params.parentEntry,
        parentSessionKey: params.parentSessionKey,
        sessionKey: params.sessionKey,
        storePath: resolveParentForkStorePath(params),
        ...(params.forkFrom ? { forkFrom: params.forkFrom } : {}),
        ...(params.targetStorePath ? { targetStorePath: params.targetStorePath } : {}),
    });
}
function normalizeForkTarget(params) {
    const keys = new Set();
    const remember = (value) => {
        const trimmed = value.trim();
        if (trimmed) {
            keys.add(trimmed);
        }
    };
    remember(params.canonicalKey);
    for (const key of params.storeKeys ?? []) {
        remember(key);
    }
    return { canonicalKey: params.canonicalKey, storeKeys: [...keys] };
}
/**
 * Forks the parent transcript and persists the child session entry through one
 * storage boundary operation.
 */
export async function forkSessionEntryFromParent(params) {
    const storePath = resolveParentForkStorePath(params);
    return await forkSessionEntryFromParentTarget({
        agentId: params.agentId,
        decisionSkipPatch: params.decisionSkipPatch,
        fallbackEntry: params.fallbackEntry,
        parentTarget: normalizeForkTarget({
            canonicalKey: params.parentSessionKey,
            storeKeys: params.parentStoreKeys,
        }),
        patch: params.patch,
        sessionTarget: normalizeForkTarget({
            canonicalKey: params.sessionKey,
            storeKeys: params.sessionStoreKeys,
        }),
        skipForkWhen: params.skipForkWhen,
        skipPatch: params.skipPatch,
        storePath,
    });
}
