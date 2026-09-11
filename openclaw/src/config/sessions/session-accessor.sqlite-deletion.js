import { AsyncLocalStorage } from "node:async_hooks";
import { captureAgentHarnessSessionDeletions, } from "../../agents/harness/session-deletion.js";
import { createSqliteLifecycleAggregateError } from "../../infra/sqlite-coordinator.js";
import { parseAgentSessionKey } from "../../routing/session-key.js";
import { isCompetingSessionWorkAdmissionActive, runExclusiveSessionLifecycleMutation, } from "../../sessions/session-lifecycle-admission.js";
import { deferOpenClawAgentPostCommitPublication, runOpenClawAgentWriteTransaction, } from "../../state/openclaw-agent-db.js";
import { resolveSessionStorePathCore } from "./paths.js";
import { runExclusiveSqliteSessionWrite, } from "./session-accessor.sqlite-scope.js";
const deletions = new AsyncLocalStorage();
const transactionMutations = new AsyncLocalStorage();
/** Keep ordinary updates serialized; release the writer only for native or artifact preparation. */
export async function runPreparedSqliteSessionWrite(scope, prepare) {
    const prepared = await runExclusiveSqliteSessionWrite(scope, async () => {
        const write = await prepare();
        return write.deletedEntries.length || write.beforeCommit
            ? { write }
            : { result: await write.commit() };
    });
    if (!prepared.write) {
        return prepared.result;
    }
    const write = prepared.write;
    return await withSqliteSessionDeletions(scope, write.deletedEntries, async (assertCurrent) => {
        await write.beforeCommit?.();
        return await runExclusiveSqliteSessionWrite(scope, async () => {
            assertCurrent();
            return await write.commit();
        });
    });
}
/** Prepare owner leases before entering a physical writer or changing any transcript state. */
export async function withSqliteSessionDeletions(scope, entries, run) {
    const targets = [
        ...new Map(entries
            .filter(({ entry }) => entry.sessionId)
            .map(({ sessionKey, entry }) => [
            sessionKey,
            {
                agentId: parseAgentSessionKey(sessionKey)?.agentId ?? scope.agentId,
                sessionKey,
                sessionId: entry.sessionId,
                ...(entry.lifecycleRevision ? { lifecycleRevision: entry.lifecycleRevision } : {}),
                ...(entry.agentHarnessId ? { agentHarnessId: entry.agentHarnessId } : {}),
            },
        ])).values(),
    ].toSorted((a, b) => a.sessionKey.localeCompare(b.sessionKey));
    const ownerStorePath = scope.ownerStorePath ??
        resolveSessionStorePathCore(undefined, { agentId: scope.agentId, env: scope.env });
    const assertTargetIdle = (target) => {
        if (isCompetingSessionWorkAdmissionActive(ownerStorePath, [target.sessionKey, target.sessionId])) {
            throw new Error(`Cannot delete session while competing work is in flight for ${target.sessionKey}; retry after the run completes`);
        }
    };
    targets.forEach(assertTargetIdle);
    const prepare = captureAgentHarnessSessionDeletions();
    const invoke = async (prepared) => {
        const assertCurrent = () => {
            targets.forEach(assertTargetIdle);
            for (const mutations of prepared.values()) {
                mutations.forEach((mutation) => mutation.assertCurrent());
            }
        };
        assertCurrent();
        return await deletions.run(new Map(targets.map((target) => [
            target.sessionKey,
            {
                target,
                mutations: prepared.get(target.sessionKey) ?? [],
                assertIdle: () => assertTargetIdle(target),
            },
        ])), () => run(assertCurrent));
    };
    return await runExclusiveSessionLifecycleMutation({
        scope: ownerStorePath,
        identities: targets.flatMap((target) => [target.sessionKey, target.sessionId]),
        run: async () => (prepare ? await prepare(targets, invoke) : await invoke(new Map())),
    });
}
/** Called only at the synchronous SQL edge, after the operation revalidates its row snapshot. */
export function commitSqliteSessionDeletion(sessionKey, entry) {
    const prepared = deletions.getStore()?.get(sessionKey);
    if (!prepared) {
        if (captureAgentHarnessSessionDeletions()) {
            throw new Error(`Session deletion requires prepared harness ownership: ${sessionKey}`);
        }
        return;
    }
    if (prepared.target.sessionId !== entry.sessionId ||
        prepared.target.lifecycleRevision !== entry.lifecycleRevision) {
        throw new Error(`Session changed before deletion: ${sessionKey}`);
    }
    prepared.assertIdle();
    const rollback = transactionMutations.getStore();
    if (!rollback) {
        throw new Error(`Session deletion requires its synchronous transaction: ${sessionKey}`);
    }
    for (const mutation of prepared.mutations) {
        rollback.push(mutation);
        mutation.commit();
    }
}
/** Roll back companion state only if SQLite failed before COMMIT, never after publication. */
export function runSqliteSessionDeletionTransaction(operation, options, transactionOptions) {
    if (!deletions.getStore() || transactionMutations.getStore()) {
        return runOpenClawAgentWriteTransaction(operation, options, transactionOptions);
    }
    const rollback = [];
    let committed = false;
    try {
        return transactionMutations.run(rollback, () => runOpenClawAgentWriteTransaction((database) => {
            deferOpenClawAgentPostCommitPublication(database, () => {
                committed = true;
            });
            return operation(database);
        }, options, transactionOptions));
    }
    catch (error) {
        const failures = [error];
        if (!committed) {
            for (const mutation of rollback.toReversed()) {
                try {
                    mutation.rollback();
                }
                catch (rollbackError) {
                    failures.push(rollbackError);
                }
            }
        }
        if (failures.length > 1) {
            throw createSqliteLifecycleAggregateError(failures, "Session deletion rollback failed", error);
        }
        throw error;
    }
}
