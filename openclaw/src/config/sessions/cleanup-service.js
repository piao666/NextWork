// Session cleanup service for store entries and transcript/artifact files.
// Supports dry-run/apply modes, stale pruning, missing transcript fixes, DM-scope retirement, and disk budgets.
import fs from "node:fs";
import path from "node:path";
import { getLogger } from "../../logging/logger.js";
import { normalizeAgentId, parseAgentSessionKey } from "../../routing/session-key.js";
import { createSessionsCleanupFailure, SessionsCleanupFailureError, } from "./cleanup-result.js";
import { pruneUnreferencedSessionArtifacts, resolveSessionArtifactCanonicalPathsForEntry, } from "./disk-budget.js";
import { resolveSessionStorePathCore } from "./paths.js";
import { applySessionEntryLifecycleMutation, inspectTranscriptEventsSync, listSessionEntriesCore, purgeDeletedAgentSessionEntries, } from "./session-accessor.js";
import { enforceSqliteSessionHistoryDiskBudget, inspectSqliteSessionHistoryDiskBudget, } from "./session-history-eviction.js";
import { resolveSqliteTargetFromSessionStorePath } from "./session-sqlite-target.js";
import { collectSessionMaintenancePreserveKeysForStore } from "./store-maintenance-preserve.js";
import { resolveMaintenanceConfig } from "./store-maintenance-runtime.js";
import { archiveStaleDashboardEntries, capEntryCount, pruneStaleModelRunEntries, pruneStaleEntries, shouldPreserveMaintenanceEntry, shouldRunModelRunPrune, } from "./store-maintenance.js";
import { resolveSessionStoreCompatibilityAgentId, resolveSessionStoreTargets, } from "./targets.js";
export { createSessionsCleanupFailure, isSessionsCleanupPartialResult, serializeSessionCleanupResult, SessionsCleanupFailureError, } from "./cleanup-result.js";
function resolveCleanupSqlitePath(target) {
    return resolveSqliteTargetFromSessionStorePath(target.storePath, { agentId: target.agentId })
        .path;
}
function loadCleanupSessionStore(target, options = {}) {
    if (options.createIfMissing !== true && !fs.existsSync(resolveCleanupSqlitePath(target))) {
        return {};
    }
    return Object.fromEntries(listSessionEntriesCore({
        agentId: target.agentId,
        storePath: target.storePath,
    }).map(({ sessionKey, entry }) => [sessionKey, entry]));
}
function isTranscriptMessageRole(role) {
    return (role === "user" ||
        role === "assistant" ||
        role === "tool" ||
        role === "toolResult" ||
        role === "system");
}
function isTranscriptMessageRecord(entry) {
    if (!entry || typeof entry !== "object") {
        return false;
    }
    const record = entry;
    if (record.type === "message") {
        return true;
    }
    if (record.type === undefined &&
        record.message &&
        typeof record.message === "object" &&
        isTranscriptMessageRole(record.message.role)) {
        return true;
    }
    return record.type === undefined && isTranscriptMessageRole(record.role);
}
function inspectConfirmedMessageFreeTranscript(params) {
    try {
        const inspection = inspectTranscriptEventsSync(params);
        return inspection.events.some(isTranscriptMessageRecord) ? undefined : inspection;
    }
    catch {
        return undefined;
    }
}
/** Resolves the action label for one session key from cleanup key sets. */
export function resolveSessionCleanupAction(params) {
    if (params.dmScopeRetiredKeys.has(params.key)) {
        return "retire-dm-scope";
    }
    if (params.missingKeys.has(params.key)) {
        return "prune-missing";
    }
    if (params.modelRunPrunedKeys.has(params.key)) {
        return "prune-model-run";
    }
    if (params.archivedKeys?.has(params.key)) {
        return "archive-dashboard";
    }
    if (params.staleKeys.has(params.key)) {
        return "prune-stale";
    }
    if (params.cappedKeys.has(params.key)) {
        return "cap-overflow";
    }
    return "keep";
}
function isMainScopeStaleDirectSessionKey(params) {
    if ((params.cfg.session?.dmScope ?? "main") !== "main") {
        return false;
    }
    if (params.activeKey && params.key === params.activeKey) {
        return false;
    }
    const parsed = parseAgentSessionKey(params.key);
    if (!parsed || normalizeAgentId(parsed.agentId) !== normalizeAgentId(params.targetAgentId)) {
        return false;
    }
    const parts = parsed.rest.split(":");
    // A nested agent wrapper is opaque plugin identity, never a stale DM route.
    if (parts[0] === "agent") {
        return false;
    }
    return ((parts.length === 2 && parts[0] === "direct" && Boolean(parts[1])) ||
        (parts.length === 3 && Boolean(parts[0]) && parts[1] === "direct" && Boolean(parts[2])) ||
        (parts.length === 4 &&
            Boolean(parts[0]) &&
            Boolean(parts[1]) &&
            parts[2] === "direct" &&
            Boolean(parts[3])));
}
function retireMainScopeDirectSessionEntries(params) {
    let retired = 0;
    for (const [key, entry] of Object.entries(params.store)) {
        // Scope repair cannot retire a user-shelved archive; deletion stays explicit.
        if (entry.archivedAt !== undefined) {
            continue;
        }
        if (isMainScopeStaleDirectSessionKey({
            cfg: params.cfg,
            targetAgentId: params.targetAgentId,
            key,
            activeKey: params.activeKey,
        })) {
            params.onRetired?.(key, entry);
            delete params.store[key];
            retired += 1;
        }
    }
    return retired;
}
function pruneMissingTranscriptEntries(params) {
    let removed = 0;
    for (const [key, entry] of Object.entries(params.store)) {
        // `--fix-missing` cannot release harness ownership or delete a user-shelved archive.
        if ((entry?.modelSelectionLocked === true || entry?.archivedAt !== undefined) &&
            shouldPreserveMaintenanceEntry({ key, entry })) {
            continue;
        }
        const legacySessionFile = entry.sessionFile;
        // Explicitly pending sessions and their shipped pre-flag shape may not have a first turn yet.
        if (parseAgentSessionKey(key) &&
            (entry.initializationPending === true ||
                (entry.sessionId === key &&
                    (typeof legacySessionFile !== "string" || !legacySessionFile.trim())))) {
            continue;
        }
        if (!entry?.sessionId) {
            if (parseAgentSessionKey(key)) {
                // Agent-scoped keys without session ids are valid routing entries; keep them.
                continue;
            }
            delete params.store[key];
            removed += 1;
            params.onPruned?.(key, entry);
            continue;
        }
        const inspection = inspectConfirmedMessageFreeTranscript({
            ...params.target,
            sessionId: entry.sessionId,
            sessionKey: key,
        });
        if (inspection) {
            delete params.store[key];
            removed += 1;
            params.onPruned?.(key, entry, inspection);
        }
    }
    return removed;
}
function addEntryArtifactPathsToSet(params) {
    const sessionsDir = path.dirname(params.storePath);
    for (const key of params.keys) {
        const entry = params.store[key];
        if (!entry) {
            continue;
        }
        for (const artifactPath of resolveSessionArtifactCanonicalPathsForEntry({
            sessionsDir,
            entry,
        })) {
            params.paths.add(artifactPath);
        }
    }
}
async function previewStoreCleanup(params) {
    const beforeStore = loadCleanupSessionStore(params.target, {
        createIfMissing: !params.dryRun,
    });
    // Preview always mutates a clone so dry-run output can report exact counts without touching disk.
    const previewStore = structuredClone(beforeStore);
    const staleKeys = new Set();
    const cappedKeys = new Set();
    const missingKeys = new Set();
    const modelRunPrunedKeys = new Set();
    const archivedKeys = new Set();
    const dmScopeRetiredKeys = new Set();
    const missing = params.fixMissing === true
        ? pruneMissingTranscriptEntries({
            store: previewStore,
            target: params.target,
            onPruned: (key) => {
                missingKeys.add(key);
            },
        })
        : 0;
    const dmScopeRetired = params.fixDmScope === true
        ? retireMainScopeDirectSessionEntries({
            cfg: params.cfg,
            store: previewStore,
            targetAgentId: params.target.agentId,
            activeKey: params.activeKey,
            onRetired: (key) => {
                dmScopeRetiredKeys.add(key);
            },
        })
        : 0;
    const preserveSessionKeys = collectSessionMaintenancePreserveKeysForStore({
        storePath: params.target.storePath,
        store: previewStore,
        baseKeys: [params.activeKey],
    });
    const modelRunPruned = shouldRunModelRunPrune({
        maintenance: params.maintenance,
        entryCount: Object.keys(previewStore).length,
        // `sessions cleanup` applies the cap immediately (apply path forces maintenance and the
        // preview caps unconditionally below), so mirror that here: prune stale probes before the
        // forced cap can evict real sessions in their place.
        force: true,
    })
        ? pruneStaleModelRunEntries(previewStore, params.maintenance.modelRunPruneAfterMs, {
            log: false,
            preserveKeys: preserveSessionKeys,
            preserveRecentMs: params.maintenance.preserveRecentMs,
            onPruned: ({ key }) => {
                modelRunPrunedKeys.add(key);
            },
        })
        : 0;
    const archived = archiveStaleDashboardEntries(previewStore, params.maintenance.archiveDashboardAfterMs, {
        log: false,
        onArchived: ({ key }) => {
            archivedKeys.add(key);
        },
        preserveKeys: preserveSessionKeys,
    });
    const pruned = pruneStaleEntries(previewStore, params.maintenance.pruneAfterMs, {
        log: false,
        preserveKeys: preserveSessionKeys,
        preserveRecentMs: params.maintenance.preserveRecentMs,
        onPruned: ({ key }) => {
            staleKeys.add(key);
        },
    });
    const capped = capEntryCount(previewStore, params.maintenance.maxEntries, {
        log: false,
        preserveKeys: preserveSessionKeys,
        preserveRecentMs: params.maintenance.preserveRecentMs,
        onCapped: ({ key }) => {
            cappedKeys.add(key);
        },
    });
    const entryCleanupArtifactPaths = new Set();
    addEntryArtifactPathsToSet({
        paths: entryCleanupArtifactPaths,
        store: beforeStore,
        storePath: params.target.storePath,
        keys: modelRunPrunedKeys,
    });
    addEntryArtifactPathsToSet({
        paths: entryCleanupArtifactPaths,
        store: beforeStore,
        storePath: params.target.storePath,
        keys: staleKeys,
    });
    addEntryArtifactPathsToSet({
        paths: entryCleanupArtifactPaths,
        store: beforeStore,
        storePath: params.target.storePath,
        keys: cappedKeys,
    });
    addEntryArtifactPathsToSet({
        paths: entryCleanupArtifactPaths,
        store: beforeStore,
        storePath: params.target.storePath,
        keys: dmScopeRetiredKeys,
    });
    const diskBudgetPreview = fs.existsSync(resolveCleanupSqlitePath(params.target))
        ? await inspectSqliteSessionHistoryDiskBudget({
            agentId: params.target.agentId,
            storePath: params.target.storePath,
            mode: params.mode,
            maintenance: params.maintenance,
        })
        : { diskBudget: null, wouldMutate: false };
    const diskBudget = diskBudgetPreview.diskBudget;
    const unreferencedArtifacts = await pruneUnreferencedSessionArtifacts({
        store: previewStore,
        storePath: params.target.storePath,
        olderThanMs: params.maintenance.pruneAfterMs,
        dryRun: true,
        excludeCanonicalPaths: entryCleanupArtifactPaths,
    });
    const beforeCount = Object.keys(beforeStore).length;
    const afterPreviewCount = Object.keys(previewStore).length;
    const wouldMutate = missing > 0 ||
        dmScopeRetired > 0 ||
        modelRunPruned > 0 ||
        archived > 0 ||
        pruned > 0 ||
        capped > 0 ||
        unreferencedArtifacts.removedFiles > 0 ||
        (diskBudget?.removedEntries ?? 0) > 0 ||
        (diskBudget?.removedFiles ?? 0) > 0 ||
        diskBudgetPreview.wouldMutate;
    const summary = {
        agentId: params.target.agentId,
        storePath: params.target.storePath,
        mode: params.mode,
        dryRun: params.dryRun,
        beforeCount,
        afterCount: afterPreviewCount,
        missing,
        dmScopeRetired,
        modelRunPruned,
        archived,
        pruned,
        capped,
        unreferencedArtifacts,
        diskBudget,
        wouldMutate,
    };
    return {
        summary,
        beforeStore,
        missingKeys,
        modelRunPrunedKeys,
        archivedKeys,
        staleKeys,
        cappedKeys,
        dmScopeRetiredKeys,
    };
}
/** Runs session cleanup preview/apply for the selected store targets. */
export async function runSessionsCleanup(params) {
    const { cfg, opts } = params;
    const maintenance = resolveMaintenanceConfig();
    const mode = opts.enforce ? "enforce" : maintenance.mode;
    const targets = params.targets ??
        resolveSessionStoreTargets(cfg, {
            store: opts.store,
            agent: opts.agent,
            allAgents: opts.allAgents,
        });
    const previewResults = [];
    for (const target of targets) {
        const result = await previewStoreCleanup({
            cfg,
            target,
            maintenance,
            mode,
            dryRun: Boolean(opts.dryRun),
            activeKey: opts.activeKey,
            fixMissing: Boolean(opts.fixMissing),
            fixDmScope: Boolean(opts.fixDmScope),
        });
        previewResults.push(result);
    }
    const appliedSummaries = [];
    let failingTarget;
    let failingTargetLifecycleCommitted = false;
    try {
        if (!opts.dryRun) {
            for (const target of targets) {
                failingTarget = target;
                failingTargetLifecycleCommitted = false;
                const applyStore = loadCleanupSessionStore(target, { createIfMissing: true });
                const missingRemovals = [];
                const dmScopeRetiredRemovals = [];
                if (opts.fixMissing) {
                    pruneMissingTranscriptEntries({
                        store: applyStore,
                        target,
                        onPruned: (sessionKey, entry, inspection) => {
                            missingRemovals.push({
                                sessionKey,
                                expectedEntry: structuredClone(entry),
                                archiveRemovedTranscript: true,
                                ...(inspection ? { expectedTranscriptSnapshot: inspection.snapshot } : {}),
                            });
                        },
                    });
                }
                if (opts.fixDmScope) {
                    retireMainScopeDirectSessionEntries({
                        cfg,
                        store: applyStore,
                        targetAgentId: target.agentId,
                        activeKey: opts.activeKey,
                        onRetired: (sessionKey, entry) => {
                            dmScopeRetiredRemovals.push({
                                sessionKey,
                                expectedEntry: structuredClone(entry),
                                archiveRemovedTranscript: true,
                            });
                        },
                    });
                }
                const removals = [
                    ...missingRemovals,
                    ...dmScopeRetiredRemovals,
                ];
                const lifecycleResult = await applySessionEntryLifecycleMutation({
                    agentId: target.agentId,
                    storePath: target.storePath,
                    removals,
                    activeSessionKey: opts.activeKey,
                    maintenanceOverride: {
                        ...maintenance,
                        mode,
                    },
                    onLifecycleCommitted: () => {
                        failingTargetLifecycleCommitted = true;
                    },
                });
                const postApplyStore = loadCleanupSessionStore(target, { createIfMissing: true });
                const appliedUnreferencedArtifacts = mode === "warn"
                    ? null
                    : await pruneUnreferencedSessionArtifacts({
                        store: postApplyStore,
                        storePath: target.storePath,
                        olderThanMs: maintenance.pruneAfterMs,
                        dryRun: false,
                    });
                const removedSessionKeys = new Set(lifecycleResult.removedSessionKeys);
                const unreferencedArtifacts = mode === "warn"
                    ? {
                        scannedFiles: 0,
                        removedFiles: 0,
                        freedBytes: 0,
                        olderThanMs: maintenance.pruneAfterMs,
                    }
                    : (appliedUnreferencedArtifacts ?? {
                        scannedFiles: 0,
                        removedFiles: 0,
                        freedBytes: 0,
                        olderThanMs: maintenance.pruneAfterMs,
                    });
                const appliedDiskBudget = await enforceSqliteSessionHistoryDiskBudget({
                    agentId: target.agentId,
                    storePath: target.storePath,
                    mode,
                    maintenance,
                });
                const missing = missingRemovals.filter(({ sessionKey }) => removedSessionKeys.has(sessionKey)).length;
                const dmScopeRetired = dmScopeRetiredRemovals.filter(({ sessionKey }) => removedSessionKeys.has(sessionKey)).length;
                const maintenanceRemovedEntries = lifecycleResult.modelRunPruned + lifecycleResult.pruned + lifecycleResult.capped;
                const summary = {
                    agentId: target.agentId,
                    storePath: target.storePath,
                    mode,
                    dryRun: false,
                    beforeCount: lifecycleResult.beforeCount,
                    afterCount: lifecycleResult.afterCount,
                    missing,
                    dmScopeRetired,
                    modelRunPruned: lifecycleResult.modelRunPruned,
                    archived: lifecycleResult.archived,
                    pruned: lifecycleResult.pruned,
                    capped: lifecycleResult.capped,
                    unreferencedArtifacts,
                    diskBudget: appliedDiskBudget,
                    wouldMutate: lifecycleResult.removedEntries > 0 ||
                        lifecycleResult.archived > 0 ||
                        maintenanceRemovedEntries > 0 ||
                        unreferencedArtifacts.removedFiles > 0 ||
                        (appliedDiskBudget?.removedEntries ?? 0) > 0 ||
                        (appliedDiskBudget?.removedFiles ?? 0) > 0 ||
                        // Checkpoint/incremental-vacuum reclamation mutates the store
                        // even when no session or archive was removed.
                        (appliedDiskBudget != null &&
                            appliedDiskBudget.totalBytesAfter < appliedDiskBudget.totalBytesBefore),
                    applied: true,
                    appliedCount: lifecycleResult.afterCount,
                };
                appliedSummaries.push(summary);
            }
        }
    }
    catch (cause) {
        // A first-store failure preserves the existing rejection contract. Once a
        // store commits, the owner must return its summary with the later failure.
        if (!failingTarget) {
            throw cause;
        }
        const failure = createSessionsCleanupFailure(failingTarget, cause, failingTargetLifecycleCommitted);
        if (appliedSummaries.length === 0) {
            throw new SessionsCleanupFailureError(failure, cause);
        }
        return {
            mode,
            previewResults,
            appliedSummaries,
            failure,
        };
    }
    return { mode, previewResults, appliedSummaries };
}
/** Purge session store entries for a deleted agent (#65524). Best-effort. */
export async function purgeAgentSessionStoreEntries(cfg, agentId) {
    const normalizedAgentId = normalizeAgentId(agentId);
    let storePath = typeof cfg.session?.store === "string" ? cfg.session.store : "<default>";
    try {
        storePath = resolveSessionStorePathCore(cfg.session?.store, {
            agentId: normalizedAgentId,
        });
        const sqliteTarget = resolveSqliteTargetFromSessionStorePath(storePath, {
            agentId: normalizedAgentId,
            defaultAgentId: resolveSessionStoreCompatibilityAgentId(cfg),
        });
        if (!fs.existsSync(sqliteTarget.path)) {
            return false;
        }
        await purgeDeletedAgentSessionEntries({
            cfg,
            agentId: normalizedAgentId,
            storeAgentId: sqliteTarget.agentId ?? normalizedAgentId,
            storePath,
        });
        return false;
    }
    catch (error) {
        getLogger().warn("session store purge failed during agent deletion", {
            agentId: normalizedAgentId,
            error,
            storePath,
        });
        return true;
    }
}
