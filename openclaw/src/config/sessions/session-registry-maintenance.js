// Storage-neutral session registry maintenance for task-owned cron run cleanup.
import fs from "node:fs";
import { parseAgentSessionKey } from "../../sessions/session-key-utils.js";
import { applySessionEntryLifecycleMutation, listSessionEntriesCore, } from "./session-accessor.js";
import { resolveSqliteTargetFromSessionStorePath } from "./session-sqlite-target.js";
import { collectActiveSessionWorkAdmissionKeys } from "./store-maintenance-preserve.js";
import { pruneStaleEntries } from "./store-maintenance.js";
function parseCronRunSessionJobId(sessionKey) {
    const parsed = parseAgentSessionKey(sessionKey);
    if (!parsed) {
        return undefined;
    }
    return /^cron:([^:]+):run:[^:]+(?:$|:)/u.exec(parsed.rest)?.[1];
}
function buildSessionRegistryPreserveKeys(params) {
    const preserveKeys = collectActiveSessionWorkAdmissionKeys({
        storePath: params.storePath,
        store: params.store,
    }) ?? new Set();
    let preservedRunning = 0;
    for (const key of Object.keys(params.store)) {
        const jobId = parseCronRunSessionJobId(key);
        if (!jobId) {
            // This sweep owns only cron-run rows; all ordinary sessions are preserved.
            preserveKeys.add(key);
            continue;
        }
        if (params.runningCronJobIds.has(jobId)) {
            preserveKeys.add(key);
            preservedRunning += 1;
        }
    }
    return { preserveKeys, preservedRunning };
}
function pruneSessionRegistryStore(params) {
    const { preserveKeys, preservedRunning } = buildSessionRegistryPreserveKeys({
        runningCronJobIds: params.runningCronJobIds,
        storePath: params.storePath,
        store: params.store,
    });
    const pruned = pruneStaleEntries(params.store, params.retentionMs, {
        log: false,
        onPruned: params.removals
            ? ({ key, entry }) => {
                params.removals?.push({
                    sessionKey: key,
                    expectedEntry: entry,
                    archiveRemovedTranscript: true,
                });
            }
            : undefined,
        preserveKeys,
    });
    return {
        afterCount: Object.keys(params.store).length,
        preservedRunning,
        pruned,
    };
}
/**
 * Runs task session-registry maintenance for one resolved agent store.
 * Preview prunes a clone; apply uses one store-sized write transaction and
 * skips generic session maintenance so non-cron rows stay outside this sweep.
 */
export async function runSessionRegistryMaintenanceForStore(params) {
    const { agentId, storePath } = params;
    const sqliteTarget = resolveSqliteTargetFromSessionStorePath(storePath, { agentId });
    if (sqliteTarget.path && !fs.existsSync(sqliteTarget.path)) {
        return {
            beforeCount: 0,
            afterCount: 0,
            preservedRunning: 0,
            pruned: 0,
        };
    }
    const beforeStore = Object.fromEntries(listSessionEntriesCore({ agentId, storePath }).map(({ sessionKey, entry }) => [
        sessionKey,
        entry,
    ]));
    const beforeCount = Object.keys(beforeStore).length;
    if (!params.apply) {
        const previewStore = structuredClone(beforeStore);
        return {
            beforeCount,
            ...pruneSessionRegistryStore({
                retentionMs: params.retentionMs,
                runningCronJobIds: params.runningCronJobIds,
                storePath,
                store: previewStore,
            }),
        };
    }
    const applyStore = structuredClone(beforeStore);
    const removals = [];
    const applied = pruneSessionRegistryStore({
        retentionMs: params.retentionMs,
        removals,
        runningCronJobIds: params.runningCronJobIds,
        storePath,
        store: applyStore,
    });
    if (removals.length > 0) {
        const mutation = await applySessionEntryLifecycleMutation({
            agentId,
            storePath,
            removals,
            skipMaintenance: true,
        });
        return {
            afterCount: mutation.afterCount,
            beforeCount,
            preservedRunning: applied.preservedRunning,
            pruned: mutation.removedEntries,
        };
    }
    return {
        beforeCount,
        ...applied,
    };
}
