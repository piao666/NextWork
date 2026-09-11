import { runExclusiveSessionLifecycleMutation } from "../sessions/session-lifecycle-admission.js";
export class WorkerDispatchTargetChangedError extends Error {
    code = "invalid_state";
}
export async function runWorkerPlacementSessionBarrier(params) {
    const target = params.sessionRuntime.resolveGatewaySessionStoreTargetWithStore({
        cfg: params.getConfig(),
        key: params.sessionKey,
        agentId: params.agentId,
        clone: false,
    });
    return await runExclusiveSessionLifecycleMutation({
        scope: target.storePath,
        identities: [params.sessionKey, target.canonicalKey, ...target.storeKeys, params.sessionId],
        run: async () => {
            const { config, target: currentTarget, entry, worktree, } = resolveWorkerPlacementSessionTarget({
                sessionRuntime: params.sessionRuntime,
                config: params.getConfig(),
                sessionId: params.sessionId,
                sessionKey: params.sessionKey,
                agentId: params.agentId,
                expectedTarget: target,
                errorMessage: `Session ${params.sessionKey} changed before cloud worker ${params.action}. Retry.`,
            });
            if (entry.archivedAt !== undefined) {
                throw new WorkerDispatchTargetChangedError(`Session ${params.sessionKey} was archived before cloud worker ${params.action}. Retry.`);
            }
            const currentRuntime = params.sessionRuntime.resolveWorkerPlacementSessionRuntime({
                cfg: config,
                entry,
                agentId: currentTarget.agentId,
                sessionKey: currentTarget.canonicalKey,
            });
            if (params.sessionRuntime.resolveWorkerPlacementExecutionMode(currentRuntime) !==
                params.executionMode) {
                throw new WorkerDispatchTargetChangedError(`Session ${params.sessionKey} runtime changed to ${currentRuntime} before cloud worker ${params.action}. Retry.`);
            }
            return await params.run(worktree);
        },
    });
}
/** Keep canonical session identity and its live managed worktree in one lifecycle fence. */
export function resolveWorkerPlacementSessionTarget(params) {
    const target = params.sessionRuntime.resolveGatewaySessionStoreTargetWithStore({
        cfg: params.config,
        key: params.sessionKey,
        agentId: params.agentId,
        clone: false,
    });
    const entry = params.sessionRuntime.resolveCanonicalSessionEntryFromStoreKeys(target.store, target.storeKeys);
    const worktree = params.sessionRuntime.managedWorktrees.findLiveByOwner("session", target.canonicalKey);
    const expected = params.expectedTarget;
    const targetChangedError = () => expected
        ? new WorkerDispatchTargetChangedError(params.errorMessage)
        : new Error(params.errorMessage);
    if (expected &&
        (target.storePath !== expected.storePath ||
            target.canonicalKey !== expected.canonicalKey ||
            target.agentId !== expected.agentId)) {
        throw targetChangedError();
    }
    if (!entry || entry.sessionId !== params.sessionId || !entry.worktree?.id) {
        throw targetChangedError();
    }
    if (!worktree || worktree.id !== entry.worktree.id || worktree.ownerId !== target.canonicalKey) {
        throw targetChangedError();
    }
    return { config: params.config, target, entry, worktree };
}
