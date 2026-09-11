// Doctor cron storage repair mechanics for legacy stores, run logs, payloads, and Codex refs.
import { normalizeOptionalString } from "../../../../packages/normalization-core/src/string-coerce.js";
import { tryResolveAmbientOwnerAgentId } from "../../../agents/agent-scope-config.js";
import { formatCliCommand } from "../../../cli/command-format.js";
import { loadCronJobsStoreWithConfigJobs, loadCronJobsStoreWithConfigJobsReadOnly, resolveCronJobsStorePath, saveCronJobsStore, saveCronJobsStoreWithMetadata, saveCronQuarantinedJobs, } from "../../../cron/store.js";
import { formatErrorMessage as errorMessage } from "../../../infra/errors.js";
import { parseAgentSessionKey } from "../../../routing/session-key.js";
import { shortenHomePath } from "../../../utils.js";
import { migrateLegacyDreamingPayloadShape } from "./dreaming-payload-migration.js";
import { migrateLegacyNotifyFallback } from "./legacy-notify.js";
import { archiveLegacyCronQuarantineForMigration, loadLegacyCronQuarantineForMigration, } from "./legacy-quarantine-migration.js";
import { legacyCronRunLogFilesExist, migrateLegacyCronRunLogsToSqlite, } from "./legacy-run-log-migration.js";
import { archiveLegacyCronStoreForMigration, assertLegacyCronMigrationSourceCurrent, legacyCronStoreFilesExist, loadLegacyCronStoreForMigration, } from "./legacy-store-migration.js";
import { acquireLegacyCronMigrationReceipt, hasLegacyCronMigrationReceipt, hasLegacyCronMigrationReceiptReadOnly, markLegacyCronMigrationSourceRemoved, } from "./migration-ledger.js";
import { mergeLegacyCronJobs, mergeRuntimeEntryIntoConfigJob } from "./repair-plan.js";
import { planCronCodexRefRewriteAgainstPersistedConfig } from "./runtime-policy-migration.js";
import { assertCronStateSchemaSupported, rethrowSqliteSchemaVersionError, } from "./schema-safety.js";
import { collectStoredCronCodexRuntimePolicyTargets, cronCodexRuntimePolicyTargetKey, normalizeStoredCronJobs, } from "./store-migration.js";
function pluralize(count, noun) {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
function formatRunLogMigrationNote(importedFiles) {
    return importedFiles > 0
        ? ` Imported ${pluralize(importedFiles, "legacy cron run log")} into SQLite.`
        : "";
}
function readLegacyCronStorePath(cfg) {
    return cfg.cron
        ?.store;
}
function projectCronOwner(job, runtimeDefaultAgentId) {
    const explicitAgentId = normalizeOptionalString(job.agentId) ??
        parseAgentSessionKey(normalizeOptionalString(job.sessionKey))?.agentId;
    if (explicitAgentId) {
        return { kind: "explicit", agentId: explicitAgentId };
    }
    return runtimeDefaultAgentId
        ? { kind: "runtime-default", agentId: runtimeDefaultAgentId }
        : { kind: "unresolved" };
}
export async function loadLegacyCronRepairState(params) {
    const storePath = params.storePath ?? resolveCronJobsStorePath(readLegacyCronStorePath(params.cfg), params.env);
    const legacyStoreDetected = await legacyCronStoreFilesExist(storePath);
    const legacyRunLogDetected = await legacyCronRunLogFilesExist(storePath);
    const legacyQuarantine = await loadLegacyCronQuarantineForMigration(storePath);
    assertCronStateSchemaSupported(params.env);
    if (params.onlyIfLegacyDetected &&
        !legacyStoreDetected &&
        !legacyRunLogDetected &&
        !legacyQuarantine) {
        return null;
    }
    const loaded = params.readOnly
        ? await loadCronJobsStoreWithConfigJobsReadOnly(storePath, params.env)
        : await loadCronJobsStoreWithConfigJobs(storePath);
    const runtimeDefaultAgentId = tryResolveAmbientOwnerAgentId(params.cfg);
    const projectedOwnersByJobId = new Map(loaded.store.jobs.map((job) => [job.id, projectCronOwner(job, runtimeDefaultAgentId)]));
    const invalidConfigRows = [...loaded.invalidConfigRows];
    const currentJobs = loaded.configJobs.length > 0
        ? loaded.configJobs.map((job, index) => mergeRuntimeEntryIntoConfigJob({
            job,
            runtimeEntry: loaded.configJobRuntimeEntries[index],
        }))
        : loaded.store.jobs;
    let rawJobs = currentJobs;
    let legacyImportCount = 0;
    let legacyMigrationSource;
    let legacyMigrationAlreadyImported = false;
    if (legacyStoreDetected) {
        const loadedLegacy = await loadLegacyCronStoreForMigration(storePath);
        legacyMigrationSource = loadedLegacy.migrationSource;
        legacyMigrationAlreadyImported = legacyMigrationSource
            ? params.readOnly
                ? hasLegacyCronMigrationReceiptReadOnly(legacyMigrationSource)
                : hasLegacyCronMigrationReceipt(legacyMigrationSource)
            : false;
        if (!legacyMigrationAlreadyImported) {
            invalidConfigRows.push(...loadedLegacy.invalidConfigRows);
            const merged = mergeLegacyCronJobs({
                currentJobs: rawJobs,
                legacyJobs: loadedLegacy.store.jobs,
            });
            rawJobs = merged.jobs;
            legacyImportCount = merged.importedCount;
        }
    }
    return {
        storePath,
        legacyStoreDetected,
        legacyRunLogDetected,
        legacyQuarantine,
        legacyMigrationSource,
        legacyMigrationAlreadyImported,
        legacyImportCount,
        invalidConfigRows,
        projectedOwnersByJobId,
        rawJobs,
    };
}
export async function applyLegacyCronStoreRepair(params) {
    assertCronStateSchemaSupported();
    const { state } = params;
    const changes = [];
    const warnings = [];
    const runtimePolicyPlan = params.migrateCodexModelRefs === true
        ? planCronCodexRefRewriteAgainstPersistedConfig({
            cfg: params.cfg,
            targets: collectStoredCronCodexRuntimePolicyTargets(state.rawJobs),
            blockedModelIdentities: params.blockedModelIdentities,
        })
        : undefined;
    warnings.push(...(runtimePolicyPlan?.warnings ?? []));
    const blockedRuntimePolicyTargets = new Set((runtimePolicyPlan?.blockedTargets ?? []).map(cronCodexRuntimePolicyTargetKey));
    const normalized = params.normalized ??
        normalizeStoredCronJobs(state.rawJobs, {
            migrateCodexModelRefs: params.migrateCodexModelRefs,
            shouldMigrateCodexRuntimePolicyTarget: (target) => !blockedRuntimePolicyTargets.has(cronCodexRuntimePolicyTargetKey(target)),
        });
    warnings.push(...normalized.unsupportedLegacyTriggerScriptJobs.map((job) => `Cron trigger script for ${job} uses legacy Code Mode APIs that cannot be safely converted; inspect the automation and update its trigger script manually to use direct tool calls.`));
    const legacyWebhook = normalizeOptionalString(params.cfg.cron?.webhook);
    const notifyMigration = migrateLegacyNotifyFallback({
        jobs: state.rawJobs,
        legacyWebhook,
    });
    const dreamingMigration = migrateLegacyDreamingPayloadShape(state.rawJobs);
    warnings.push(...notifyMigration.warnings);
    const storeChanged = (state.legacyStoreDetected && !state.legacyMigrationAlreadyImported) ||
        state.invalidConfigRows.length > 0 ||
        normalized.mutated ||
        notifyMigration.changed ||
        dreamingMigration.changed;
    const changed = state.legacyStoreDetected ||
        state.legacyRunLogDetected ||
        state.legacyQuarantine !== undefined ||
        storeChanged;
    if (!changed && warnings.length === 0) {
        return { changes, warnings };
    }
    const quarantineEntries = [
        ...(state.legacyQuarantine?.jobs ?? []),
        ...state.invalidConfigRows,
        ...normalized.removedJobs.map((entry) => ({
            sourceIndex: entry.sourceIndex,
            reason: entry.reason,
            job: entry.job,
        })),
    ];
    const quarantine = quarantineEntries.length > 0 ? { entries: quarantineEntries, nowMs: Date.now() } : undefined;
    if (storeChanged || quarantine) {
        try {
            if (storeChanged) {
                const store = {
                    version: 1,
                    jobs: state.rawJobs,
                };
                const migrationSource = state.legacyMigrationSource;
                if (migrationSource && !state.legacyMigrationAlreadyImported) {
                    await assertLegacyCronMigrationSourceCurrent(migrationSource);
                    await saveCronJobsStoreWithMetadata(state.storePath, store, (db) => acquireLegacyCronMigrationReceipt(db, migrationSource), quarantine);
                }
                else {
                    await saveCronJobsStore(state.storePath, store, quarantine ? { quarantine } : undefined);
                }
            }
            else if (quarantine) {
                saveCronQuarantinedJobs({ storePath: state.storePath, ...quarantine });
            }
        }
        catch (err) {
            rethrowSqliteSchemaVersionError(err);
            return {
                changes,
                warnings: [
                    ...warnings,
                    `Failed writing migrated cron store at ${shortenHomePath(state.storePath)}: ${errorMessage(err)}`,
                ],
            };
        }
    }
    if (state.legacyQuarantine) {
        const archiveResult = await archiveLegacyCronQuarantineForMigration(state.legacyQuarantine);
        if (archiveResult.ok) {
            changes.push(`Cron quarantine migrated to SQLite from ${shortenHomePath(state.legacyQuarantine.path)}.`);
        }
        else {
            warnings.push(`Migrated quarantined automations to SQLite but could not archive the legacy cron file at ${shortenHomePath(state.legacyQuarantine.path)}: ${archiveResult.reason}. Remove it manually or rerun ${formatCliCommand("openclaw doctor --fix")} to retry.`);
        }
    }
    let importedRunLogs = 0;
    if (state.legacyRunLogDetected) {
        try {
            importedRunLogs = (await migrateLegacyCronRunLogsToSqlite(state.storePath)).importedFiles;
        }
        catch (err) {
            rethrowSqliteSchemaVersionError(err);
            warnings.push(`Failed importing legacy cron run logs at ${shortenHomePath(state.storePath)}: ${errorMessage(err)}`);
        }
    }
    if (state.legacyStoreDetected) {
        const archiveResult = await archiveLegacyCronStoreForMigration(state.storePath, state.legacyMigrationSource);
        if (archiveResult.ok) {
            if (state.legacyMigrationSource) {
                try {
                    markLegacyCronMigrationSourceRemoved(state.legacyMigrationSource);
                }
                catch (err) {
                    rethrowSqliteSchemaVersionError(err);
                    warnings.push(`Cron store was archived, but its migration receipt could not be finalized: ${errorMessage(err)}`);
                }
            }
            changes.push(`Cron store migrated to SQLite at ${shortenHomePath(state.storePath)}.${formatRunLogMigrationNote(importedRunLogs)}`);
        }
        else {
            // SQLite already holds the migrated jobs, but the legacy file could not be
            // archived (e.g. EXDEV copy+unlink failed), so report it honestly instead of
            // claiming a finished migration; doctor re-detects the leftover and retries.
            for (const failure of archiveResult.failures) {
                warnings.push(`Migrated automations to SQLite but could not archive the legacy cron file at ${shortenHomePath(failure.path)}: ${failure.reason}. Remove it manually or rerun ${formatCliCommand("openclaw doctor --fix")} to retry.`);
            }
        }
    }
    else if (state.legacyRunLogDetected && importedRunLogs > 0) {
        changes.push(`Cron run logs migrated to SQLite at ${shortenHomePath(state.storePath)}.${formatRunLogMigrationNote(importedRunLogs)}`);
    }
    else if (storeChanged) {
        changes.push(`Cron store normalized at ${shortenHomePath(state.storePath)}.`);
    }
    if (dreamingMigration.rewrittenCount > 0) {
        changes.push(`Rewrote ${pluralize(dreamingMigration.rewrittenCount, "managed dreaming job")} to run as an isolated agent turn so dreaming no longer requires heartbeat.`);
    }
    if (normalized.legacyTriggerScriptJobs.length > 0) {
        changes.push(`Rewrote ${pluralize(normalized.legacyTriggerScriptJobs.length, "legacy cron trigger script")} to canonical direct tool calls: ${normalized.legacyTriggerScriptJobs.join(", ")}.`);
    }
    return {
        changes,
        warnings,
        codexRuntimePolicyTargets: normalized.codexRuntimePolicyTargets,
    };
}
export async function repairLegacyCronStoreWithoutPrompt(params) {
    const storePath = resolveCronJobsStorePath(normalizeOptionalString(readLegacyCronStorePath(params.cfg)));
    let state;
    try {
        state = await loadLegacyCronRepairState({
            cfg: params.cfg,
            onlyIfLegacyDetected: true,
        });
    }
    catch (err) {
        rethrowSqliteSchemaVersionError(err);
        return {
            changes: [],
            warnings: [
                `Failed reading legacy cron storage at ${shortenHomePath(storePath)}: ${errorMessage(err)}`,
            ],
        };
    }
    if (!state) {
        return { changes: [], warnings: [] };
    }
    return await applyLegacyCronStoreRepair({ ...params, state });
}
/** Read legacy Codex cron targets without changing either cron storage or config. */
export async function collectCronCodexRuntimePolicyTargetsReadOnly(params) {
    const storePath = resolveCronJobsStorePath(normalizeOptionalString(readLegacyCronStorePath(params.cfg)));
    try {
        const state = await loadLegacyCronRepairState({ cfg: params.cfg, readOnly: true });
        return {
            targets: state ? collectStoredCronCodexRuntimePolicyTargets(state.rawJobs) : [],
            warnings: [],
        };
    }
    catch (err) {
        rethrowSqliteSchemaVersionError(err);
        return {
            targets: [],
            warnings: [
                `Failed reading cron storage at ${shortenHomePath(storePath)} while planning Codex model migration: ${errorMessage(err)}`,
            ],
        };
    }
}
/** Commit Codex cron refs only after their model-scoped config policy is durable. */
export async function repairCronCodexModelRefsAfterConfigWrite(params) {
    const storePath = resolveCronJobsStorePath(normalizeOptionalString(readLegacyCronStorePath(params.cfg)));
    try {
        const state = await loadLegacyCronRepairState({ cfg: params.cfg });
        return state
            ? await applyLegacyCronStoreRepair({
                cfg: params.cfg,
                state,
                migrateCodexModelRefs: true,
                blockedModelIdentities: params.blockedModelIdentities,
            })
            : { changes: [], warnings: [] };
    }
    catch (err) {
        rethrowSqliteSchemaVersionError(err);
        return {
            changes: [],
            warnings: [
                `Failed reading cron storage at ${shortenHomePath(storePath)} while committing Codex model migration: ${errorMessage(err)}`,
            ],
        };
    }
}
