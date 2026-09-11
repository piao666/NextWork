import fs from "node:fs";
import path from "node:path";
import { expectDefined } from "@openclaw/normalization-core";
import { asSafeIntegerInRange } from "@openclaw/normalization-core/number-coercion";
import { copyPluginInstallRecordMap, createPluginInstallRecordMap, getPluginInstallRecordMapEntry, parsePluginInstallRecordMap, serializePluginInstallRecordMap, setPluginInstallRecordMapEntry, } from "../config/plugin-install-record-map.js";
import { parseInstalledPluginIndex } from "../plugins/installed-plugin-index-store.js";
import { INSTALLED_PLUGIN_INDEX_MIGRATION_VERSION, INSTALLED_PLUGIN_INDEX_VERSION, } from "../plugins/installed-plugin-index.js";
import { runOpenClawStateWriteTransaction } from "../state/openclaw-state-db.js";
import { deliveryQueueMetadata } from "./delivery-queue-sqlite-bound.js";
import { inferDeliveryQueueFailureRetention, projectDeliveryQueueTerminalEntry, } from "./delivery-queue-sqlite.types.js";
import { openNodeSqliteDatabase } from "./node-sqlite.js";
import { parseRegistryNpmSpec } from "./npm-registry-spec.js";
import { migrationFileExists, safeReadDir } from "./state-migrations.fs.js";
import { insertTaskDeliveryRowSql, insertTaskRunRowSql, legacyBindValue, listSqliteColumns, normalizeLegacySqliteInteger, pickLegacyColumn, readLegacyTaskDeliveryRows, readLegacyTaskRows, } from "./state-migrations.task-sidecar-rows.js";
export { normalizeLegacySqliteInteger };
// Move the canonical database first so a partial archive never leaves a
// readable database separated from committed WAL rows. Pending sidecars are
// detected and archived without reopening the migrated database.
export const PLUGIN_STATE_SQLITE_SIDECAR_SUFFIXES = ["", "-shm", "-wal", "-journal"];
export const TASK_STATE_SQLITE_SIDECAR_SUFFIXES = PLUGIN_STATE_SQLITE_SIDECAR_SUFFIXES;
const LEGACY_DELIVERY_QUEUE_DIRS = [
    { label: "outbound delivery queue", queueName: "outbound", dirName: "delivery-queue" },
    { label: "session delivery queue", queueName: "session", dirName: "session-delivery-queue" },
];
class LegacyTaskStateSidecarConflictError extends Error {
    conflictedKeys;
    constructor(conflictedKeys) {
        super("legacy task-state sidecar conflicts with shared state");
        this.conflictedKeys = conflictedKeys;
    }
}
export function resolveLegacyPluginStateSidecarPath(stateDir) {
    return path.join(stateDir, "plugin-state", "state.sqlite");
}
export function resolveLegacyTaskRunsSidecarPath(stateDir) {
    return path.join(stateDir, "tasks", "runs.sqlite");
}
export function resolveLegacyFlowRunsSidecarPath(stateDir) {
    return path.join(stateDir, "flows", "registry.sqlite");
}
export function readLegacyPluginStateSidecarRows(sourcePath) {
    const db = openNodeSqliteDatabase(sourcePath, { readOnly: true });
    try {
        return db
            .prepare(`
          SELECT plugin_id, namespace, entry_key, value_json, created_at, expires_at
          FROM plugin_state_entries
          ORDER BY plugin_id ASC, namespace ASC, entry_key ASC
        `)
            .all();
    }
    finally {
        db.close();
    }
}
export function legacyPluginStateRowsMatch(existing, legacy) {
    return (existing.value_json === legacy.value_json &&
        normalizeLegacySqliteInteger(existing.created_at) ===
            normalizeLegacySqliteInteger(legacy.created_at) &&
        normalizeLegacySqliteInteger(existing.expires_at) ===
            normalizeLegacySqliteInteger(legacy.expires_at));
}
export function isLegacyPluginStateRowExpired(row, now) {
    const expiresAt = normalizeLegacySqliteInteger(row.expires_at);
    return expiresAt !== null && expiresAt <= now;
}
export function hasPendingSqliteSidecarArchive(sourcePath, suffixes) {
    return (!migrationFileExists(sourcePath) &&
        migrationFileExists(`${sourcePath}.migrated`) &&
        suffixes.some((suffix) => suffix !== "" && migrationFileExists(`${sourcePath}${suffix}`)));
}
function firstFreeArchivePath(sourcePath) {
    for (let index = 2;; index++) {
        const candidate = `${sourcePath}.migrated.${index}`;
        if (!fs.existsSync(candidate)) {
            return candidate;
        }
    }
}
function archiveLegacyFileSource(params) {
    const archivedPath = `${params.sourcePath}.migrated`;
    try {
        if (migrationFileExists(archivedPath)) {
            // Import has already committed before archival. Identical archive bytes
            // preserve the same snapshot, so the leftover source can be removed.
            if (fs.readFileSync(params.sourcePath).equals(fs.readFileSync(archivedPath))) {
                fs.rmSync(params.sourcePath, { force: true });
                return { sourcePath: params.sourcePath, targetPath: archivedPath, action: "removed" };
            }
            const nextArchivePath = firstFreeArchivePath(params.sourcePath);
            fs.renameSync(params.sourcePath, nextArchivePath);
            return { sourcePath: params.sourcePath, targetPath: nextArchivePath, action: "archived" };
        }
        fs.renameSync(params.sourcePath, archivedPath);
        return { sourcePath: params.sourcePath, targetPath: archivedPath, action: "archived" };
    }
    catch (err) {
        params.warnings.push(`Failed archiving ${params.label} ${params.sourcePath}: ${String(err)}`);
        return null;
    }
}
function recordArchiveCollisionResolutions(changes, label, resolutions) {
    for (const resolution of resolutions) {
        changes.push(resolution.action === "removed"
            ? `Removed already-archived ${label} legacy source ${resolution.sourcePath}`
            : `Archived ${label} legacy source → ${resolution.targetPath}`);
    }
}
function archiveLegacySqliteSidecar(params) {
    const existingSources = PLUGIN_STATE_SQLITE_SIDECAR_SUFFIXES.map((suffix) => `${params.sourcePath}${suffix}`).filter(migrationFileExists);
    if (existingSources.length === 0) {
        return;
    }
    const resolutions = [];
    for (const sourcePath of existingSources) {
        const resolution = archiveLegacyFileSource({
            sourcePath,
            label: `${params.label} sidecar`,
            warnings: params.warnings,
        });
        if (!resolution) {
            return;
        }
        resolutions.push(resolution);
    }
    if (resolutions.every((resolution) => resolution.action === "archived" &&
        resolution.targetPath === `${resolution.sourcePath}.migrated`)) {
        params.changes.push(`Archived ${params.label} sidecar legacy source → ${params.sourcePath}.migrated`);
    }
    else {
        recordArchiveCollisionResolutions(params.changes, `${params.label} sidecar`, resolutions);
    }
}
export function archiveLegacyPluginStateSidecar(params) {
    archiveLegacySqliteSidecar({ ...params, label: "plugin-state" });
}
export function readLegacyInstalledPluginIndex(sourcePath) {
    try {
        const parsed = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
        const current = parseInstalledPluginIndex(parsed);
        if (current) {
            return current;
        }
        const topLevelInstallRecords = readLegacyTopLevelInstallRecords(parsed);
        const installRecords = topLevelInstallRecords === undefined
            ? readLegacyEmbeddedInstallRecords(parsed)
            : topLevelInstallRecords;
        if (!installRecords) {
            return null;
        }
        return parseInstalledPluginIndex({
            version: INSTALLED_PLUGIN_INDEX_VERSION,
            hostContractVersion: "legacy",
            compatRegistryVersion: "legacy",
            migrationVersion: INSTALLED_PLUGIN_INDEX_MIGRATION_VERSION,
            policyHash: "legacy",
            generatedAtMs: 0,
            installRecords,
            plugins: [],
            diagnostics: [],
        });
    }
    catch {
        return null;
    }
}
function readLegacyTopLevelInstallRecords(parsed) {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return null;
    }
    const legacy = parsed;
    const key = Object.hasOwn(legacy, "installRecords")
        ? "installRecords"
        : Object.hasOwn(legacy, "records")
            ? "records"
            : undefined;
    return key ? parsePluginInstallRecordMap(legacy[key]) : undefined;
}
function readLegacyEmbeddedInstallRecords(parsed) {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return null;
    }
    const plugins = parsed.plugins;
    if (!Array.isArray(plugins)) {
        return null;
    }
    const records = createPluginInstallRecordMap();
    let found = false;
    for (const plugin of plugins) {
        if (!plugin || typeof plugin !== "object" || Array.isArray(plugin)) {
            return null;
        }
        if (!Object.hasOwn(plugin, "installRecord")) {
            continue;
        }
        const pluginId = plugin.pluginId;
        const installRecord = plugin.installRecord;
        if (typeof pluginId !== "string" || !pluginId.trim()) {
            return null;
        }
        setPluginInstallRecordMapEntry(records, pluginId, installRecord);
        found = true;
    }
    return found ? parsePluginInstallRecordMap(records) : null;
}
export function legacyInstalledPluginIndexMatches(current, legacy) {
    return (serializePluginInstallRecordMap(current.installRecords) ===
        serializePluginInstallRecordMap(legacy.installRecords) &&
        JSON.stringify(current.plugins) === JSON.stringify(legacy.plugins) &&
        JSON.stringify(current.diagnostics) === JSON.stringify(legacy.diagnostics));
}
function readInstallRecordField(record, key) {
    return record[key];
}
function readInstallRecordStringField(record, key) {
    const value = readInstallRecordField(record, key);
    return typeof value === "string" ? value : undefined;
}
function legacyInstallRecordHasCurrentResolvedIdentity(params) {
    const { currentRecord, legacyRecord } = params;
    const currentResolvedSpec = readInstallRecordStringField(currentRecord, "resolvedSpec");
    const legacySpec = readInstallRecordStringField(legacyRecord, "spec");
    if (legacySpec) {
        return currentResolvedSpec === legacySpec;
    }
    const legacyResolvedSpec = readInstallRecordStringField(legacyRecord, "resolvedSpec");
    return Boolean(legacyResolvedSpec && currentResolvedSpec === legacyResolvedSpec);
}
function readAuthoritativeCurrentNpmIdentity(record) {
    const resolvedName = readInstallRecordStringField(record, "resolvedName");
    const resolvedVersion = readInstallRecordStringField(record, "resolvedVersion");
    if (resolvedName && resolvedVersion) {
        return { name: resolvedName, version: resolvedVersion };
    }
    const resolvedSpec = readInstallRecordStringField(record, "resolvedSpec");
    const parsed = resolvedSpec ? parseRegistryNpmSpec(resolvedSpec) : null;
    if (parsed?.selectorKind === "exact-version" && parsed.selector) {
        return { name: parsed.name, version: parsed.selector };
    }
    return null;
}
function legacyNpmInstallRecordSupersededByCurrent(params) {
    const { currentRecord, legacyRecord } = params;
    if (currentRecord.source !== "npm" || legacyRecord.source !== "npm") {
        return false;
    }
    const legacySpec = readInstallRecordStringField(legacyRecord, "spec");
    const legacyParsedSpec = legacySpec ? parseRegistryNpmSpec(legacySpec) : null;
    if (legacyParsedSpec?.selectorKind !== "exact-version") {
        return false;
    }
    const currentIdentity = readAuthoritativeCurrentNpmIdentity(currentRecord);
    return Boolean(currentIdentity &&
        legacyParsedSpec.selector &&
        currentIdentity.name === legacyParsedSpec.name &&
        currentIdentity.version === legacyParsedSpec.selector);
}
function legacyInstallRecordCoveredByCurrent(currentRecord, legacyRecord) {
    if (currentRecord.source !== legacyRecord.source) {
        return false;
    }
    if (legacyNpmInstallRecordSupersededByCurrent({ currentRecord, legacyRecord })) {
        return true;
    }
    for (const key of Object.keys(legacyRecord).toSorted()) {
        const currentValue = readInstallRecordField(currentRecord, key);
        if (currentValue === readInstallRecordField(legacyRecord, key)) {
            continue;
        }
        if (key === "spec" &&
            legacyInstallRecordHasCurrentResolvedIdentity({ currentRecord, legacyRecord })) {
            continue;
        }
        if ((key === "resolvedAt" || key === "installedAt") && typeof currentValue === "string") {
            continue;
        }
        return false;
    }
    return true;
}
export function mergeLegacyInstalledPluginIndexRecords(current, legacy) {
    const installRecords = copyPluginInstallRecordMap(current.installRecords);
    const conflicts = [];
    let addedCount = 0;
    for (const [pluginId, legacyRecord] of Object.entries(legacy.installRecords)) {
        const currentRecord = getPluginInstallRecordMapEntry(installRecords, pluginId);
        if (!currentRecord) {
            setPluginInstallRecordMapEntry(installRecords, pluginId, legacyRecord);
            addedCount += 1;
            continue;
        }
        if (!legacyInstallRecordCoveredByCurrent(currentRecord, legacyRecord)) {
            conflicts.push(pluginId);
        }
    }
    return {
        merged: {
            ...current,
            installRecords,
        },
        addedCount,
        conflicts,
    };
}
export function archiveLegacyInstalledPluginIndex(params) {
    const resolution = archiveLegacyFileSource({
        sourcePath: params.sourcePath,
        label: "plugin install index",
        warnings: params.warnings,
    });
    if (!resolution) {
        return;
    }
    params.changes.push(resolution.action === "removed"
        ? `Removed already-archived plugin install index legacy source ${params.sourcePath}`
        : `Archived plugin install index legacy source → ${resolution.targetPath}`);
}
function hardenLegacyImportSource(params) {
    try {
        fs.chmodSync(params.sourcePath, 0o600);
        return true;
    }
    catch (err) {
        params.warnings.push(`Failed securing ${params.label} legacy source: ${String(err)}`);
        return false;
    }
}
export function archiveLegacyImportSource(params) {
    if (!hardenLegacyImportSource(params)) {
        return;
    }
    const resolution = archiveLegacyFileSource({
        sourcePath: params.sourcePath,
        label: `${params.label} legacy source`,
        warnings: params.warnings,
    });
    if (!resolution) {
        return;
    }
    if (resolution.action === "archived") {
        try {
            fs.chmodSync(resolution.targetPath, 0o600);
        }
        catch (err) {
            params.warnings.push(`Failed securing archived ${params.label} legacy source: ${String(err)}`);
        }
    }
    params.changes.push(resolution.action === "removed"
        ? `Removed already-archived ${params.label} legacy source ${params.sourcePath}`
        : `Archived ${params.label} legacy source → ${resolution.targetPath}`);
}
function legacyKeyValue(value) {
    if (typeof value === "string") {
        return value;
    }
    if (typeof value === "number" || typeof value === "bigint") {
        return `${value}`;
    }
    return "";
}
function normalizeLegacyFlowRow(row) {
    const syncMode = row.sync_mode === "task_mirrored" || row.shape === "single_task" ? "task_mirrored" : "managed";
    const ownerKey = typeof row.owner_key === "string" && row.owner_key.trim()
        ? row.owner_key.trim()
        : typeof row.owner_session_key === "string"
            ? row.owner_session_key.trim()
            : "";
    const controllerId = syncMode === "managed"
        ? typeof row.controller_id === "string" && row.controller_id.trim()
            ? row.controller_id.trim()
            : "core/legacy-restored"
        : null;
    return {
        flow_id: legacyBindValue(row.flow_id ?? ""),
        shape: legacyBindValue(row.shape),
        sync_mode: syncMode,
        owner_key: ownerKey,
        requester_origin_json: legacyBindValue(row.requester_origin_json),
        controller_id: controllerId,
        revision: normalizeLegacySqliteInteger(row.revision) ?? 0,
        status: legacyBindValue(row.status ?? ""),
        notify_policy: legacyBindValue(row.notify_policy ?? ""),
        goal: legacyBindValue(row.goal ?? ""),
        current_step: legacyBindValue(row.current_step),
        blocked_task_id: legacyBindValue(row.blocked_task_id),
        blocked_summary: legacyBindValue(row.blocked_summary),
        state_json: legacyBindValue(row.state_json),
        wait_json: legacyBindValue(row.wait_json),
        cancel_requested_at: normalizeLegacySqliteInteger(row.cancel_requested_at),
        created_at: normalizeLegacySqliteInteger(row.created_at) ?? 0,
        updated_at: normalizeLegacySqliteInteger(row.updated_at) ?? 0,
        ended_at: normalizeLegacySqliteInteger(row.ended_at),
    };
}
function legacyRowsMatch(existing, incoming, columns) {
    return columns.every((column) => normalizeLegacySqliteInteger(existing[column]) ===
        normalizeLegacySqliteInteger(incoming[column]));
}
function readLegacyFlowRows(sourcePath) {
    const db = openNodeSqliteDatabase(sourcePath, { readOnly: true });
    try {
        const columns = listSqliteColumns(db, "flow_runs");
        if (columns.size === 0) {
            return [];
        }
        const selectColumns = [
            "flow_id",
            pickLegacyColumn(columns, "shape"),
            pickLegacyColumn(columns, "sync_mode"),
            pickLegacyColumn(columns, "owner_key"),
            pickLegacyColumn(columns, "owner_session_key"),
            pickLegacyColumn(columns, "requester_origin_json"),
            pickLegacyColumn(columns, "controller_id"),
            pickLegacyColumn(columns, "revision", "0"),
            "status",
            "notify_policy",
            "goal",
            pickLegacyColumn(columns, "current_step"),
            pickLegacyColumn(columns, "blocked_task_id"),
            pickLegacyColumn(columns, "blocked_summary"),
            pickLegacyColumn(columns, "state_json"),
            pickLegacyColumn(columns, "wait_json"),
            pickLegacyColumn(columns, "cancel_requested_at"),
            "created_at",
            "updated_at",
            pickLegacyColumn(columns, "ended_at"),
        ];
        return db
            .prepare(`SELECT ${selectColumns.join(", ")} FROM flow_runs ORDER BY created_at ASC, flow_id ASC`)
            .all()
            .map((row) => normalizeLegacyFlowRow(row));
    }
    finally {
        db.close();
    }
}
function insertFlowRunRowSql(db, row) {
    db.prepare(`
      INSERT INTO flow_runs (
        flow_id, shape, sync_mode, owner_key, requester_origin_json, controller_id, revision,
        status, notify_policy, goal, current_step, blocked_task_id, blocked_summary, state_json,
        wait_json, cancel_requested_at, created_at, updated_at, ended_at
      ) VALUES (
        @flow_id, @shape, @sync_mode, @owner_key, @requester_origin_json, @controller_id,
        @revision, @status, @notify_policy, @goal, @current_step, @blocked_task_id,
        @blocked_summary, @state_json, @wait_json, @cancel_requested_at, @created_at,
        @updated_at, @ended_at
      )
    `).run(row);
}
async function migrateLegacyTaskRunsSidecar(params) {
    const sourcePath = resolveLegacyTaskRunsSidecarPath(params.stateDir);
    if (!migrationFileExists(sourcePath)) {
        const changes = [];
        const warnings = [];
        if (hasPendingSqliteSidecarArchive(sourcePath, TASK_STATE_SQLITE_SIDECAR_SUFFIXES)) {
            archiveLegacySqliteSidecar({ sourcePath, label: "task registry", changes, warnings });
        }
        return { changes, warnings };
    }
    const changes = [];
    const warnings = [];
    let taskRows;
    let deliveryRows;
    try {
        taskRows = readLegacyTaskRows(sourcePath);
        deliveryRows = readLegacyTaskDeliveryRows(sourcePath);
    }
    catch (err) {
        return {
            changes,
            warnings: [`Failed reading task registry sidecar ${sourcePath}: ${String(err)}`],
        };
    }
    try {
        const conflicts = [];
        let importedTasks = 0;
        let importedDeliveryStates = 0;
        let skippedOrphanDeliveryStates = 0;
        runOpenClawStateWriteTransaction(({ db }) => {
            const taskColumns = [
                "runtime",
                "task_kind",
                "source_id",
                "requester_session_key",
                "owner_key",
                "scope_kind",
                "child_session_key",
                "parent_flow_id",
                "parent_task_id",
                "agent_id",
                "requester_agent_id",
                "run_id",
                "label",
                "task",
                "status",
                "delivery_status",
                "notify_policy",
                "created_at",
                "started_at",
                "ended_at",
                "last_event_at",
                "cleanup_after",
                "error",
                "progress_summary",
                "terminal_summary",
                "terminal_outcome",
                "detail_json",
            ];
            for (const row of taskRows) {
                const taskId = legacyKeyValue(expectDefined(row.task_id, "task migration row key"));
                const existing = db
                    .prepare(`SELECT ${taskColumns.join(", ")} FROM task_runs WHERE task_id = ?`)
                    .get(taskId);
                if (existing) {
                    if (!legacyRowsMatch(existing, row, taskColumns)) {
                        conflicts.push(taskId);
                    }
                    continue;
                }
                insertTaskRunRowSql(db, row);
                importedTasks++;
            }
            const deliveryColumns = ["requester_origin_json", "last_notified_event_at"];
            for (const row of deliveryRows) {
                const taskId = legacyKeyValue(expectDefined(row.task_id, "delivery migration row key"));
                const existing = db
                    .prepare(`SELECT requester_origin_json, last_notified_event_at FROM task_delivery_state WHERE task_id = ?`)
                    .get(taskId);
                if (existing) {
                    if (!legacyRowsMatch(existing, row, deliveryColumns)) {
                        conflicts.push(`${taskId}/delivery`);
                    }
                    continue;
                }
                const taskExists = db.prepare("SELECT 1 FROM task_runs WHERE task_id = ?").get(taskId);
                if (!taskExists) {
                    skippedOrphanDeliveryStates++;
                    continue;
                }
                insertTaskDeliveryRowSql(db, row);
                importedDeliveryStates++;
            }
            if (conflicts.length > 0) {
                throw new LegacyTaskStateSidecarConflictError(conflicts);
            }
        }, { env: { ...process.env, OPENCLAW_STATE_DIR: params.stateDir } });
        if (importedTasks > 0) {
            changes.push(`Migrated ${importedTasks} task registry sidecar ${importedTasks === 1 ? "row" : "rows"} → shared SQLite state`);
        }
        if (importedDeliveryStates > 0) {
            changes.push(`Migrated ${importedDeliveryStates} task delivery sidecar ${importedDeliveryStates === 1 ? "row" : "rows"} → shared SQLite state`);
        }
        if (skippedOrphanDeliveryStates > 0) {
            warnings.push(`Skipped ${skippedOrphanDeliveryStates} orphan task delivery sidecar ${skippedOrphanDeliveryStates === 1 ? "row" : "rows"} with no task run`);
        }
    }
    catch (err) {
        if (err instanceof LegacyTaskStateSidecarConflictError) {
            return {
                changes,
                warnings: [
                    `Left task registry sidecar in place because ${err.conflictedKeys.length} ${err.conflictedKeys.length === 1 ? "row" : "rows"} already existed in shared state: ${err.conflictedKeys[0]}`,
                ],
            };
        }
        return {
            changes,
            warnings: [`Failed migrating task registry sidecar ${sourcePath}: ${String(err)}`],
        };
    }
    archiveLegacySqliteSidecar({ sourcePath, label: "task registry", changes, warnings });
    return { changes, warnings };
}
async function migrateLegacyFlowRunsSidecar(params) {
    const sourcePath = resolveLegacyFlowRunsSidecarPath(params.stateDir);
    if (!migrationFileExists(sourcePath)) {
        const changes = [];
        const warnings = [];
        if (hasPendingSqliteSidecarArchive(sourcePath, TASK_STATE_SQLITE_SIDECAR_SUFFIXES)) {
            archiveLegacySqliteSidecar({ sourcePath, label: "task flow", changes, warnings });
        }
        return { changes, warnings };
    }
    const changes = [];
    const warnings = [];
    let rows;
    try {
        rows = readLegacyFlowRows(sourcePath);
    }
    catch (err) {
        return {
            changes,
            warnings: [`Failed reading task flow sidecar ${sourcePath}: ${String(err)}`],
        };
    }
    try {
        const conflicts = [];
        let imported = 0;
        runOpenClawStateWriteTransaction(({ db }) => {
            const columns = [
                "shape",
                "sync_mode",
                "owner_key",
                "requester_origin_json",
                "controller_id",
                "revision",
                "status",
                "notify_policy",
                "goal",
                "current_step",
                "blocked_task_id",
                "blocked_summary",
                "state_json",
                "wait_json",
                "cancel_requested_at",
                "created_at",
                "updated_at",
                "ended_at",
            ];
            for (const row of rows) {
                const flowId = legacyKeyValue(expectDefined(row.flow_id, "flow migration row key"));
                const existing = db
                    .prepare(`SELECT ${columns.join(", ")} FROM flow_runs WHERE flow_id = ?`)
                    .get(flowId);
                if (existing) {
                    if (!legacyRowsMatch(existing, row, columns)) {
                        conflicts.push(flowId);
                    }
                    continue;
                }
                insertFlowRunRowSql(db, row);
                imported++;
            }
            if (conflicts.length > 0) {
                throw new LegacyTaskStateSidecarConflictError(conflicts);
            }
        }, { env: { ...process.env, OPENCLAW_STATE_DIR: params.stateDir } });
        if (imported > 0) {
            changes.push(`Migrated ${imported} task flow sidecar ${imported === 1 ? "row" : "rows"} → shared SQLite state`);
        }
    }
    catch (err) {
        if (err instanceof LegacyTaskStateSidecarConflictError) {
            return {
                changes,
                warnings: [
                    `Left task flow sidecar in place because ${err.conflictedKeys.length} ${err.conflictedKeys.length === 1 ? "row" : "rows"} already existed in shared state: ${err.conflictedKeys[0]}`,
                ],
            };
        }
        return {
            changes,
            warnings: [`Failed migrating task flow sidecar ${sourcePath}: ${String(err)}`],
        };
    }
    archiveLegacySqliteSidecar({ sourcePath, label: "task flow", changes, warnings });
    return { changes, warnings };
}
export async function migrateLegacyTaskStateSidecars(params) {
    const taskRuns = await migrateLegacyTaskRunsSidecar(params);
    const flowRuns = await migrateLegacyFlowRunsSidecar(params);
    return {
        changes: [...taskRuns.changes, ...flowRuns.changes],
        warnings: [...taskRuns.warnings, ...flowRuns.warnings],
    };
}
export function resolveLegacyDeliveryQueuePath(stateDir, dirName) {
    return path.join(stateDir, dirName);
}
export function listLegacyDeliveryQueueFiles(queueDir) {
    const pending = safeReadDir(queueDir)
        .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
        .map((entry) => ({ sourcePath: path.join(queueDir, entry.name), status: "pending" }));
    const failedDir = path.join(queueDir, "failed");
    const failed = safeReadDir(failedDir)
        .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
        .map((entry) => ({
        sourcePath: path.join(failedDir, entry.name),
        status: "failed",
    }));
    return [...pending, ...failed];
}
export function listLegacyDeliveryQueueDeliveredMarkers(queueDir) {
    return safeReadDir(queueDir)
        .filter((entry) => entry.isFile() && entry.name.endsWith(".delivered"))
        .map((entry) => path.join(queueDir, entry.name));
}
function readLegacyDeliveryQueueEntry(sourcePath) {
    try {
        const parsed = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? parsed
            : null;
    }
    catch {
        return null;
    }
}
function buildLegacyDeliveryQueueRow(params) {
    const originalEnqueuedAt = asSafeIntegerInRange(params.entry.enqueuedAt, { min: 0 }) ?? params.now;
    const retryCount = asSafeIntegerInRange(params.entry.retryCount, { min: 0 }) ?? 0;
    const lastAttemptAt = asSafeIntegerInRange(params.entry.lastAttemptAt, { min: 0 });
    const platformSendStartedAt = asSafeIntegerInRange(params.entry.platformSendStartedAt, {
        min: 0,
    });
    const failed = params.status === "failed";
    const retention = failed
        ? inferDeliveryQueueFailureRetention(params.entry, params.id, params.queueName)
        : undefined;
    if (failed && !retention) {
        return null;
    }
    const failedAt = failed
        ? (asSafeIntegerInRange(params.entry.failedAt, { min: 0 }) ??
            lastAttemptAt ??
            originalEnqueuedAt)
        : null;
    const enqueuedAt = failedAt ?? originalEnqueuedAt;
    const meta = failed ? undefined : deliveryQueueMetadata(params.queueName, params.entry);
    const retainedEntry = {
        ...params.entry,
        id: params.id,
        enqueuedAt,
        retryCount,
    };
    if (lastAttemptAt === undefined) {
        delete retainedEntry.lastAttemptAt;
    }
    else {
        retainedEntry.lastAttemptAt = lastAttemptAt;
    }
    if (platformSendStartedAt === undefined) {
        delete retainedEntry.platformSendStartedAt;
    }
    else {
        retainedEntry.platformSendStartedAt = platformSendStartedAt;
    }
    const failedEntry = failed
        ? projectDeliveryQueueTerminalEntry({ id: params.id, retryCount }, enqueuedAt, "failed", retention)
        : undefined;
    return {
        queue_name: params.queueName,
        id: params.id,
        status: params.status,
        entry_kind: meta?.entryKind ?? null,
        session_key: meta?.sessionKey ?? null,
        channel: meta?.channel ?? null,
        target: meta?.target ?? null,
        account_id: meta?.accountId ?? null,
        retry_count: retryCount,
        last_attempt_at: !failed ? (lastAttemptAt ?? null) : null,
        last_error: !failed && typeof params.entry.lastError === "string" ? params.entry.lastError : null,
        recovery_state: failed
            ? (failedEntry?.recoveryState ?? null)
            : typeof params.entry.recoveryState === "string"
                ? params.entry.recoveryState
                : null,
        platform_send_started_at: !failed ? (platformSendStartedAt ?? null) : null,
        entry_json: JSON.stringify(failedEntry ?? retainedEntry),
        enqueued_at: enqueuedAt,
        updated_at: params.now,
        failed_at: failedAt,
    };
}
function legacyDeliveryQueueRowsMatch(existing, incoming) {
    return [
        "status",
        "entry_kind",
        "session_key",
        "channel",
        "target",
        "account_id",
        "retry_count",
        "last_attempt_at",
        "last_error",
        "recovery_state",
        "platform_send_started_at",
        "entry_json",
        "enqueued_at",
        "failed_at",
    ].every((column) => {
        const left = existing[column];
        const right = incoming[column];
        if (typeof left === "bigint" || typeof right === "bigint") {
            return (normalizeLegacySqliteInteger(left) ===
                normalizeLegacySqliteInteger(right));
        }
        return left === right;
    });
}
function removeLegacyDeliveryQueueDir(params) {
    try {
        fs.rmSync(params.queueDir, { recursive: true });
        params.changes.push(`Removed ${params.label} legacy source ${params.queueDir}`);
    }
    catch (err) {
        params.warnings.push(`Failed removing ${params.label} ${params.queueDir}: ${String(err)}`);
    }
}
function removeLegacyDeliveryQueueMarkers(markerPaths, label, warnings) {
    let removed = 0;
    for (const markerPath of markerPaths) {
        try {
            fs.rmSync(markerPath, { force: true });
            removed++;
        }
        catch (err) {
            warnings.push(`Failed removing ${label} marker ${markerPath}: ${String(err)}`);
            return null;
        }
    }
    return removed;
}
export async function migrateLegacyDeliveryQueues(params) {
    const changes = [];
    const warnings = [];
    for (const queue of LEGACY_DELIVERY_QUEUE_DIRS) {
        const queueDir = resolveLegacyDeliveryQueuePath(params.stateDir, queue.dirName);
        const files = listLegacyDeliveryQueueFiles(queueDir);
        const markerPaths = listLegacyDeliveryQueueDeliveredMarkers(queueDir);
        if (files.length === 0 && markerPaths.length === 0) {
            continue;
        }
        let imported = 0;
        let skipped = 0;
        const conflicts = [];
        try {
            runOpenClawStateWriteTransaction(({ db }) => {
                const insert = db.prepare(`
            INSERT INTO delivery_queue_entries (
              queue_name, id, status, entry_kind, session_key, channel, target, account_id,
              retry_count, last_attempt_at, last_error, recovery_state,
              platform_send_started_at, entry_json, enqueued_at, updated_at, failed_at
            ) VALUES (
              @queue_name, @id, @status, @entry_kind, @session_key, @channel, @target,
              @account_id, @retry_count, @last_attempt_at, @last_error, @recovery_state,
              @platform_send_started_at, @entry_json, @enqueued_at, @updated_at, @failed_at
            )
          `);
                const now = Date.now();
                for (const file of files) {
                    const entry = readLegacyDeliveryQueueEntry(file.sourcePath);
                    const id = typeof entry?.id === "string" ? entry.id : path.basename(file.sourcePath, ".json");
                    if (!entry || !id) {
                        skipped++;
                        continue;
                    }
                    const row = buildLegacyDeliveryQueueRow({
                        queueName: queue.queueName,
                        id,
                        status: file.status,
                        entry,
                        now,
                    });
                    if (!row) {
                        continue;
                    }
                    const existing = db
                        .prepare(`
                SELECT status, entry_kind, session_key, channel, target, account_id,
                       retry_count, last_attempt_at, last_error, recovery_state,
                       platform_send_started_at, entry_json, enqueued_at, failed_at
                  FROM delivery_queue_entries
                 WHERE queue_name = ? AND id = ?
              `)
                        .get(queue.queueName, id);
                    if (existing) {
                        if (!legacyDeliveryQueueRowsMatch(existing, row)) {
                            conflicts.push(id);
                        }
                        continue;
                    }
                    insert.run(row);
                    imported++;
                }
            }, { env: { ...process.env, OPENCLAW_STATE_DIR: params.stateDir } });
        }
        catch (err) {
            warnings.push(`Failed migrating ${queue.label} ${queueDir}: ${String(err)}`);
            continue;
        }
        const removedMarkers = removeLegacyDeliveryQueueMarkers(markerPaths, queue.label, warnings);
        if (removedMarkers === null) {
            continue;
        }
        if (removedMarkers > 0) {
            changes.push(`Removed ${removedMarkers} ${queue.label} delivered ${removedMarkers === 1 ? "marker" : "markers"}`);
        }
        if (imported > 0) {
            changes.push(`Migrated ${imported} ${queue.label} ${imported === 1 ? "entry" : "entries"} → shared SQLite state`);
        }
        if (skipped > 0) {
            warnings.push(`Skipped ${skipped} malformed ${queue.label} ${skipped === 1 ? "entry" : "entries"}`);
            warnings.push(`Left ${queue.label} in place because malformed entries need manual cleanup`);
            continue;
        }
        if (conflicts.length > 0) {
            warnings.push(`Left ${queue.label} in place because ${conflicts.length} ${conflicts.length === 1 ? "entry" : "entries"} already existed in shared state: ${conflicts[0]}`);
            continue;
        }
        removeLegacyDeliveryQueueDir({ queueDir, label: queue.label, changes, warnings });
    }
    return { changes, warnings };
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
