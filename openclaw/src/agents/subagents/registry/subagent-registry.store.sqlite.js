/**
 * Persists subagent run records in the shared sqlite state database, with
 * query-bearing identity columns indexing canonical normalized payload JSON.
 */
import { safeParseJson } from "@openclaw/normalization-core";
import { asFiniteNumber as normalizeFiniteNumber } from "@openclaw/normalization-core/number-coercion";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { sql } from "kysely";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "../../../infra/kysely-sync.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../../../state/openclaw-state-db.js";
import { normalizeDeliveryContext } from "../../../utils/delivery-context.shared.js";
import { normalizeSubagentRunState } from "./subagent-delivery-state.js";
const EXECUTION_STATUSES = new Set("queued running interrupted terminal".split(" "));
const DELIVERY_STATUSES = new Set("not_required pending in_progress delivered failed suspended discarded".split(" "));
function hasStateStatus(value, statuses) {
    return isRecord(value) && typeof value.status === "string" && statuses.has(value.status);
}
function isCanonicalSubagentRunRecord(value) {
    return (isRecord(value) &&
        hasStateStatus(value.execution, EXECUTION_STATUSES) &&
        isRecord(value.completion) &&
        typeof value.completion.required === "boolean" &&
        hasStateStatus(value.delivery, DELIVERY_STATUSES) &&
        !("handoffLeaseId" in value.delivery ||
            "handoffLeasedAt" in value.delivery ||
            "handoffInjectedAt" in value.delivery));
}
function parseJson(raw) {
    return raw ? safeParseJson(raw) : undefined;
}
/** Rehydrates one sqlite row into the normalized subagent run record shape. */
function rowToSubagentRunRecord(row) {
    const payload = parseJson(row.payload_json);
    if (!isCanonicalSubagentRunRecord(payload)) {
        return null;
    }
    // This module owns every production write and commits indexed columns with
    // this complete payload atomically; rehydrating both created competing state.
    payload.runId = row.run_id;
    payload.childSessionKey = row.child_session_key;
    payload.requesterSessionKey = row.requester_session_key;
    const controllerSessionKey = row.controller_session_key?.trim();
    if (controllerSessionKey) {
        payload.controllerSessionKey = controllerSessionKey;
    }
    else {
        delete payload.controllerSessionKey;
    }
    if (payload.requesterOrigin) {
        payload.requesterOrigin = normalizeDeliveryContext(payload.requesterOrigin);
    }
    if (payload.expectsCompletionMessage === false) {
        payload.delivery.status = "not_required";
    }
    const record = normalizeSubagentRunState(payload);
    return record.runId && record.childSessionKey && record.requesterSessionKey ? record : null;
}
/** Canonically serializes a run before an outer transaction acquires the write lock. */
export function bindSubagentRunRecord(entry) {
    const normalized = normalizeSubagentRunState(structuredClone(entry));
    if (!isCanonicalSubagentRunRecord(normalized)) {
        throw new Error("subagent run is missing canonical nested state");
    }
    return {
        run_id: normalized.runId,
        child_session_key: normalized.childSessionKey,
        controller_session_key: normalized.controllerSessionKey?.trim() || null,
        requester_session_key: normalized.requesterSessionKey,
        created_at: normalized.createdAt,
        payload_json: JSON.stringify(normalized),
    };
}
/** Upserts a prebound run on the exact supplied shared-state handle. */
export function upsertSubagentRunRowInDatabase(database, row) {
    const stateDb = getNodeSqliteKysely(database.db);
    executeSqliteQuerySync(database.db, stateDb
        .insertInto("subagent_runs")
        .values(row)
        .onConflict((conflict) => conflict.column("run_id").doUpdateSet(subagentRunRecordToSqliteUpdate(row))));
}
function subagentRunRecordToSqliteUpdate(values) {
    const { run_id: _runId, ...update } = values;
    return update;
}
function writeSubagentRunValues(values, deleteRunIds, retainedRunIds) {
    if (values.length === 0 && deleteRunIds?.length === 0 && retainedRunIds === undefined) {
        return;
    }
    runOpenClawStateWriteTransaction((database) => {
        const { db } = database;
        const stateDb = getNodeSqliteKysely(db);
        for (const row of values) {
            upsertSubagentRunRowInDatabase(database, row);
        }
        if (retainedRunIds !== undefined) {
            const deleteQuery = retainedRunIds.length === 0
                ? stateDb.deleteFrom("subagent_runs")
                : stateDb.deleteFrom("subagent_runs").where("run_id", "not in", retainedRunIds);
            executeSqliteQuerySync(db, deleteQuery);
            return;
        }
        if (deleteRunIds && deleteRunIds.length > 0) {
            executeSqliteQuerySync(db, stateDb.deleteFrom("subagent_runs").where("run_id", "in", deleteRunIds));
        }
    });
}
function readSubagentRegistryRows(scope) {
    const { db } = openOpenClawStateDatabase();
    const stateDb = getNodeSqliteKysely(db);
    let query = stateDb.selectFrom("subagent_runs").selectAll();
    if (scope?.kind === "child") {
        query = query.where("child_session_key", "=", scope.sessionKey);
    }
    else if (scope?.kind === "controller") {
        // The writer trims controller keys; older null/empty rows belong to their requester.
        query = query.where((eb) => eb.or([
            eb("controller_session_key", "=", scope.sessionKey),
            eb.and([
                eb.or([eb("controller_session_key", "is", null), eb("controller_session_key", "=", "")]),
                eb("requester_session_key", "=", scope.sessionKey),
            ]),
        ]));
    }
    return executeSqliteQuerySync(db, query.orderBy("created_at", "asc").orderBy("run_id", "asc"))
        .rows;
}
function subagentPayloadJsonValue(path) {
    return /* kysely-allow-raw: SQLite JSON1 projects bounded fields from the canonical payload column. */ sql `json_extract(payload_json, ${path})`;
}
function canonicalSubagentPayloadFilter() {
    return /* kysely-allow-raw: Keep projection eligibility identical to the full canonical payload parser. */ sql `json_valid(payload_json)
    AND json_type(payload_json, '$.execution') = 'object'
    AND json_extract(payload_json, '$.execution.status')
      IN ('queued', 'running', 'interrupted', 'terminal')
    AND json_type(payload_json, '$.completion') = 'object'
    AND json_type(payload_json, '$.completion.required') IN ('true', 'false')
    AND json_type(payload_json, '$.delivery') = 'object'
    AND json_extract(payload_json, '$.delivery.status')
      IN (
        'not_required',
        'pending',
        'in_progress',
        'delivered',
        'failed',
        'suspended',
        'discarded'
      )
    AND json_type(payload_json, '$.delivery.handoffLeaseId') IS NULL
    AND json_type(payload_json, '$.delivery.handoffLeasedAt') IS NULL
    AND json_type(payload_json, '$.delivery.handoffInjectedAt') IS NULL`;
}
function readSubagentSessionListRows() {
    const { db } = openOpenClawStateDatabase();
    const stateDb = getNodeSqliteKysely(db);
    return executeSqliteQuerySync(db, stateDb
        .selectFrom("subagent_runs")
        .select([
        "run_id",
        "child_session_key",
        "controller_session_key",
        "requester_session_key",
        "created_at",
        subagentPayloadJsonValue("$.model").as("model"),
        subagentPayloadJsonValue("$.runTimeoutSeconds").as("run_timeout_seconds"),
        subagentPayloadJsonValue("$.execution.startedAt").as("started_at"),
        subagentPayloadJsonValue("$.sessionStartedAt").as("session_started_at"),
        subagentPayloadJsonValue("$.accumulatedRuntimeMs").as("accumulated_runtime_ms"),
        subagentPayloadJsonValue("$.execution.endedAt").as("ended_at"),
        subagentPayloadJsonValue("$.endedReason").as("ended_reason"),
        subagentPayloadJsonValue("$.cleanupCompletedAt").as("cleanup_completed_at"),
        subagentPayloadJsonValue("$.generation").as("generation"),
        subagentPayloadJsonValue("$.execution.outcome.status").as("outcome_status"),
        subagentPayloadJsonValue("$.delivery.status").as("delivery_status"),
        subagentPayloadJsonValue("$.requesterAgentId").as("requester_agent_id"),
        subagentPayloadJsonValue("$.delivery.suspendedAt").as("delivery_suspended_at"),
    ])
        // Keep the projection aligned with the canonical full-registry row filter
        // without transferring and parsing the retained payload in JavaScript.
        .where(canonicalSubagentPayloadFilter())
        .orderBy("created_at", "asc")
        .orderBy("run_id", "asc")).rows;
}
function rowToSubagentRunReadRecord(row) {
    const runId = row.run_id.trim();
    const childSessionKey = row.child_session_key.trim();
    const requesterSessionKey = row.requester_session_key.trim();
    if (!runId || !childSessionKey || !requesterSessionKey) {
        return null;
    }
    const outcomeStatus = row.outcome_status === "ok" ||
        row.outcome_status === "error" ||
        row.outcome_status === "timeout" ||
        row.outcome_status === "unknown"
        ? row.outcome_status
        : undefined;
    const deliveryStatus = DELIVERY_STATUSES.has(row.delivery_status ?? "")
        ? row.delivery_status
        : undefined;
    const startedAt = normalizeFiniteNumber(row.started_at);
    const endedAt = normalizeFiniteNumber(row.ended_at);
    return Object.fromEntries(Object.entries({
        runId,
        childSessionKey,
        controllerSessionKey: row.controller_session_key?.trim() || undefined,
        requesterSessionKey,
        requesterAgentId: row.requester_agent_id?.trim() || undefined,
        model: row.model || undefined,
        generation: normalizeFiniteNumber(row.generation),
        createdAt: row.created_at,
        execution: {
            ...(startedAt !== undefined ? { startedAt } : {}),
            ...(endedAt !== undefined ? { endedAt } : {}),
            ...(outcomeStatus ? { outcome: { status: outcomeStatus } } : {}),
        },
        sessionStartedAt: normalizeFiniteNumber(row.session_started_at),
        accumulatedRuntimeMs: normalizeFiniteNumber(row.accumulated_runtime_ms),
        runTimeoutSeconds: normalizeFiniteNumber(row.run_timeout_seconds),
        endedReason: row.ended_reason || undefined,
        cleanupCompletedAt: normalizeFiniteNumber(row.cleanup_completed_at),
        delivery: deliveryStatus
            ? {
                status: deliveryStatus,
                ...(normalizeFiniteNumber(row.delivery_suspended_at) !== undefined
                    ? { suspendedAt: row.delivery_suspended_at ?? undefined }
                    : {}),
            }
            : undefined,
    }).filter(([, value]) => value !== undefined));
}
function loadScopedSubagentRuns(scope) {
    const key = scope.sessionKey.trim();
    if (!key) {
        return [];
    }
    return readSubagentRegistryRows({ ...scope, sessionKey: key }).flatMap((row) => {
        const run = rowToSubagentRunRecord(row);
        return run ? [run] : [];
    });
}
/** Loads runs controlled by one session, preserving the legacy requester fallback. */
export function loadSubagentRunsForControllerFromSqlite(controllerSessionKey) {
    return loadScopedSubagentRuns({ kind: "controller", sessionKey: controllerSessionKey });
}
/** Loads all persisted generations for one child session through its existing index. */
export function loadSubagentRunsForChildSessionFromSqlite(childSessionKey) {
    return loadScopedSubagentRuns({ kind: "child", sessionKey: childSessionKey });
}
/** Loads the canonical subagent registry from shared SQLite state. */
export function loadSubagentRegistryFromSqlite() {
    // Retired file-era runs are intentionally not recovered here: after SQLite
    // pruning, the file cannot prove whether a run is live or stale. Doctor owns discard.
    const runs = new Map();
    for (const row of readSubagentRegistryRows()) {
        const entry = rowToSubagentRunRecord(row);
        if (entry) {
            runs.set(entry.runId, entry);
        }
    }
    return runs;
}
/** Loads only the canonical fields needed to build session-list topology metadata. */
export function loadSubagentSessionListRunsFromSqlite() {
    const runs = new Map();
    for (const row of readSubagentSessionListRows()) {
        const entry = rowToSubagentRunReadRecord(row);
        if (entry) {
            runs.set(entry.runId, entry);
        }
    }
    return runs;
}
/** Saves the complete subagent run snapshot to sqlite and prunes rows not in the snapshot. */
export function saveSubagentRegistryToSqlite(runs) {
    const values = [...runs.values()].map(bindSubagentRunRecord);
    writeSubagentRunValues(values, undefined, values.map((row) => row.run_id));
}
/** Persists only named run mutations, deleting names absent from the current registry. */
export function saveSubagentRegistryChangesToSqlite(runs, changedRunIds) {
    const runIds = [...new Set(changedRunIds.map((runId) => runId.trim()).filter(Boolean))];
    const values = [];
    const deleteRunIds = [];
    for (const runId of runIds) {
        const entry = runs.get(runId);
        if (entry) {
            values.push(bindSubagentRunRecord(entry));
        }
        else {
            deleteRunIds.push(runId);
        }
    }
    writeSubagentRunValues(values, deleteRunIds);
}
