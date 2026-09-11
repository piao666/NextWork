// Storage-neutral session maintenance operations for the file-backed session store.
import path from "node:path";
import { enforceSessionDiskBudget } from "./disk-budget.js";
import { collectSessionMaintenancePreserveKeysForStore } from "./store-maintenance-preserve.js";
import { resolveMaintenanceConfig } from "./store-maintenance-runtime.js";
import { archiveStaleDashboardEntries, capEntryCount, getActiveSessionMaintenanceWarning, pruneStaleModelRunEntries, pruneStaleEntries, shouldRunModelRunPrune, shouldRunSessionEntryMaintenance, normalizeResolvedMaintenanceConfigInput, } from "./store-maintenance.js";
function resolveMaintenanceForOperation(params) {
    return params.maintenanceConfig
        ? {
            ...normalizeResolvedMaintenanceConfigInput(params.maintenanceConfig),
            ...params.maintenanceOverride,
        }
        : { ...resolveMaintenanceConfig(), ...params.maintenanceOverride };
}
function collectReferencedSessionIds(store) {
    return new Set(Object.values(store)
        .map((entry) => entry?.sessionId)
        .filter((id) => Boolean(id)));
}
function rememberRemovedSessionFile(removedSessionFiles, entry) {
    if (!removedSessionFiles.has(entry.sessionId)) {
        removedSessionFiles.set(entry.sessionId, undefined);
    }
}
async function applyWarnOnlyMaintenance(params) {
    const activeSessionKey = params.operation.activeSessionKey?.trim();
    if (activeSessionKey && params.shouldRunEntryMaintenance) {
        const warning = getActiveSessionMaintenanceWarning({
            store: params.operation.store,
            activeSessionKey,
            pruneAfterMs: params.maintenance.pruneAfterMs,
            maxEntries: params.maintenance.maxEntries,
            preserveKeys: params.preserveSessionKeys,
            preserveRecentMs: params.maintenance.preserveRecentMs,
        });
        if (warning) {
            params.operation.log.warn("session maintenance would evict active session; skipping enforcement", {
                activeSessionKey: warning.activeSessionKey,
                wouldPrune: warning.wouldPrune,
                wouldCap: warning.wouldCap,
                pruneAfterMs: warning.pruneAfterMs,
                maxEntries: warning.maxEntries,
            });
            await params.operation.onWarn?.(warning);
        }
    }
    const diskBudget = await enforceSessionDiskBudget({
        store: params.operation.store,
        storePath: params.operation.storePath,
        activeSessionKey: params.operation.activeSessionKey,
        maintenance: params.maintenance,
        warnOnly: true,
        log: params.operation.log,
    });
    await params.operation.onMaintenanceApplied?.({
        mode: params.maintenance.mode,
        beforeCount: params.beforeCount,
        afterCount: Object.keys(params.operation.store).length,
        archived: 0,
        modelRunPruned: 0,
        pruned: 0,
        capped: 0,
        diskBudget,
    });
}
async function cleanupRemovedSessionArtifacts(params) {
    // SQLite should commit entry-retention rows before this named artifact cleanup.
    // The cleanup needs the final referenced-session set so shared transcripts and
    // trajectory sidecars survive until the last referring row is gone.
    const archivedDirs = await params.operation.artifacts.archiveRemovedSessionTranscripts({
        removedSessionFiles: params.removedSessionFiles,
        referencedSessionIds: params.referencedSessionIds,
        storePath: params.operation.storePath,
        reason: "deleted",
        restrictToStoreDir: true,
    });
    if (params.removedSessionFiles.size > 0) {
        await params.operation.artifacts.removeRemovedSessionTrajectoryArtifacts({
            removedSessionFiles: params.removedSessionFiles,
            referencedSessionIds: params.referencedSessionIds,
            storePath: params.operation.storePath,
            restrictToStoreDir: true,
        });
    }
    // null retention keeps archived transcripts: they are conversation history,
    // and the disk budget (not a wall-clock timer) is the only eviction path.
    if (params.maintenance.resetArchiveRetentionMs == null) {
        return;
    }
    const targetDirs = archivedDirs.size > 0
        ? [...archivedDirs]
        : [path.dirname(path.resolve(params.operation.storePath))];
    // Both reasons ride one advisory cleanup call: earlier artifact moves may
    // have committed, so retention failure must not block the primary store save.
    await params.operation.artifacts
        .cleanupArchivedSessionTranscripts({
        directories: targetDirs,
        rules: [
            { reason: "deleted", olderThanMs: params.maintenance.resetArchiveRetentionMs },
            { reason: "reset", olderThanMs: params.maintenance.resetArchiveRetentionMs },
        ],
    })
        .catch((error) => {
        params.operation.log.warn("session transcript archive retention cleanup failed", {
            error: String(error),
        });
    });
}
async function applyEnforcedMaintenance(params) {
    const removedSessionFiles = new Map();
    const modelRunPruned = shouldRunModelRunPrune({
        maintenance: params.maintenance,
        entryCount: Object.keys(params.operation.store).length,
        force: params.forceMaintenance,
    })
        ? pruneStaleModelRunEntries(params.operation.store, params.maintenance.modelRunPruneAfterMs, {
            onPruned: ({ entry }) => {
                rememberRemovedSessionFile(removedSessionFiles, entry);
            },
            preserveKeys: params.preserveSessionKeys,
            preserveRecentMs: params.maintenance.preserveRecentMs,
        })
        : 0;
    const archived = archiveStaleDashboardEntries(params.operation.store, params.maintenance.archiveDashboardAfterMs, { preserveKeys: params.preserveSessionKeys });
    const pruned = pruneStaleEntries(params.operation.store, params.maintenance.pruneAfterMs, {
        onPruned: ({ entry }) => {
            rememberRemovedSessionFile(removedSessionFiles, entry);
        },
        preserveKeys: params.preserveSessionKeys,
        preserveRecentMs: params.maintenance.preserveRecentMs,
    });
    const countAfterPrune = Object.keys(params.operation.store).length;
    const shouldRunCapMaintenance = params.forceMaintenance ||
        shouldRunSessionEntryMaintenance({
            entryCount: countAfterPrune,
            maxEntries: params.maintenance.maxEntries,
        });
    const capped = shouldRunCapMaintenance
        ? capEntryCount(params.operation.store, params.maintenance.maxEntries, {
            onCapped: ({ entry }) => {
                rememberRemovedSessionFile(removedSessionFiles, entry);
            },
            preserveKeys: params.preserveSessionKeys,
            preserveRecentMs: params.maintenance.preserveRecentMs,
        })
        : 0;
    const referencedSessionIds = collectReferencedSessionIds(params.operation.store);
    await cleanupRemovedSessionArtifacts({
        operation: params.operation,
        maintenance: params.maintenance,
        removedSessionFiles,
        referencedSessionIds,
    });
    // Disk-budget eviction is its own transaction-sized boundary: it may delete
    // additional rows plus owned artifacts after prune/cap has settled, while
    // preserving the active session and protected runtime-provided keys.
    const diskBudget = await enforceSessionDiskBudget({
        store: params.operation.store,
        storePath: params.operation.storePath,
        activeSessionKey: params.operation.activeSessionKey,
        preserveKeys: params.preserveSessionKeys,
        maintenance: params.maintenance,
        warnOnly: false,
        log: params.operation.log,
        commitEvictedIndex: params.operation.commitReducedStore,
    });
    await params.operation.onMaintenanceApplied?.({
        mode: params.maintenance.mode,
        beforeCount: params.beforeCount,
        afterCount: Object.keys(params.operation.store).length,
        archived,
        modelRunPruned,
        pruned,
        capped,
        diskBudget,
    });
    return {
        changedStore: archived > 0 ||
            modelRunPruned > 0 ||
            pruned > 0 ||
            capped > 0 ||
            (diskBudget?.removedEntries ?? 0) > 0,
    };
}
/**
 * Applies automatic session-store maintenance to the in-memory file-store image.
 *
 * Future SQLite adapters should map this into named boundaries: entry retention,
 * removed-session artifact cleanup, disk-budget eviction, and archive retention cleanup.
 */
export async function applyFileBackedSessionStoreMaintenance(params) {
    const maintenance = resolveMaintenanceForOperation(params);
    const beforeCount = Object.keys(params.store).length;
    const forceMaintenance = params.maintenanceOverride !== undefined;
    const preserveSessionKeys = collectSessionMaintenancePreserveKeysForStore({
        storePath: params.storePath,
        store: params.store,
        baseKeys: [params.activeSessionKey],
    });
    const shouldRunEntryMaintenance = shouldRunSessionEntryMaintenance({
        entryCount: beforeCount,
        maxEntries: maintenance.maxEntries,
        force: forceMaintenance,
    });
    if (maintenance.mode === "warn") {
        await applyWarnOnlyMaintenance({
            operation: params,
            maintenance,
            beforeCount,
            shouldRunEntryMaintenance,
            preserveSessionKeys,
        });
        return { changedStore: false };
    }
    return await applyEnforcedMaintenance({
        operation: params,
        maintenance,
        beforeCount,
        forceMaintenance,
        preserveSessionKeys,
    });
}
