import { safeParseJsonRecord } from "@openclaw/normalization-core";
import { cronRunLogEntryToTaskDetail, cronRunStatusToTaskStatus, parseCronRunLogEntryObject, } from "../cron/task-run-detail.js";
import { normalizeSqliteNumber } from "./sqlite-number.js";
const CRON_RUN_LOG_TASK_IMPORT_MIGRATION_ID = "state:cron-run-logs-to-task-runs:v1";
const CRON_RUN_LOG_IMPORT_BATCH_SIZE = 500;
export function hasLegacyCronRunLogs(db) {
    return Boolean(db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cron_run_logs' LIMIT 1")
        .get());
}
function parseDetail(raw) {
    return raw ? safeParseJsonRecord(raw) : undefined;
}
function collectMirroredTasks(db) {
    const rows = db
        .prepare(`SELECT source_id, ended_at, detail_json
       FROM task_runs
       WHERE runtime = 'cron' AND source_id IS NOT NULL AND detail_json IS NOT NULL`)
        .all();
    const bySource = new Map();
    for (const row of rows) {
        const detail = parseDetail(row.detail_json);
        if (!row.source_id || detail?.kind !== "cron-run") {
            continue;
        }
        const identities = bySource.get(row.source_id) ?? [];
        identities.push({
            endedAt: normalizeSqliteNumber(row.ended_at) ?? null,
            ...(typeof detail.runId === "string" && detail.runId ? { runId: detail.runId } : {}),
        });
        bySource.set(row.source_id, identities);
    }
    return bySource;
}
function hasMirroredIdentity(identities, runId, endedAt) {
    // Mirroring is intentionally an existence check scoped only by source ID:
    // store partitions and duplicate legacy rows do not consume task identities.
    return identities.some((identity) => runId && identity.runId ? identity.runId === runId : identity.endedAt === endedAt);
}
function integerToBoolean(value) {
    return value === null || value === undefined ? undefined : Number(value) !== 0;
}
/** Legacy rows trust write-time errorReason and diagnostic redaction without recomputation. */
function parseLegacyRow(row) {
    let rawEntry;
    try {
        rawEntry = JSON.parse(row.entry_json ?? "");
    }
    catch {
        return null;
    }
    const parsed = parseCronRunLogEntryObject(rawEntry, { jobId: row.job_id });
    if (!parsed) {
        return null;
    }
    return {
        ...parsed,
        ts: normalizeSqliteNumber(row.ts) ?? parsed.ts,
        jobId: row.job_id,
        status: row.status ?? parsed.status,
        error: row.error ?? parsed.error,
        summary: row.summary ?? parsed.summary,
        delivered: integerToBoolean(row.delivered) ?? parsed.delivered,
        deliveryStatus: row.delivery_status ?? parsed.deliveryStatus,
        deliveryError: row.delivery_error ?? parsed.deliveryError,
        sessionId: row.session_id ?? parsed.sessionId,
        sessionKey: row.session_key ?? parsed.sessionKey,
        runId: row.run_id ?? parsed.runId,
        runAtMs: normalizeSqliteNumber(row.run_at_ms ?? null) ?? parsed.runAtMs,
        durationMs: normalizeSqliteNumber(row.duration_ms ?? null) ?? parsed.durationMs,
        nextRunAtMs: normalizeSqliteNumber(row.next_run_at_ms ?? null) ?? parsed.nextRunAtMs,
        model: row.model ?? parsed.model,
        provider: row.provider ?? parsed.provider,
    };
}
function ordinalKey(jobId, ts) {
    return `${jobId}\0${ts}`;
}
/** Runs inside the state schema transaction and removes the retired table after import. */
export function migrateLegacyCronRunLogsToTaskRuns(db) {
    if (!hasLegacyCronRunLogs(db)) {
        return { imported: 0, alreadyMirrored: 0, malformed: 0, skipped: true };
    }
    const mirrored = collectMirroredTasks(db);
    const ordinals = new Map();
    const insert = db.prepare(`
    INSERT INTO task_runs (
      task_id, runtime, task_kind, source_id, requester_session_key, owner_key, scope_kind,
      child_session_key, parent_flow_id, parent_task_id, agent_id, requester_agent_id, run_id,
      label, task, status, delivery_status, notify_policy, created_at, started_at, ended_at,
      last_event_at, cleanup_after, error, progress_summary, terminal_summary, terminal_outcome,
      detail_json
    ) VALUES (
      @task_id, 'cron', NULL, @source_id, '', '', 'system', @child_session_key, NULL, NULL,
      NULL, NULL, @run_id, NULL, @task, @status, 'not_applicable', 'silent', @created_at,
      @started_at, @ended_at, @ended_at, NULL, @error, NULL, @terminal_summary,
      @terminal_outcome, @detail_json
    )
  `);
    let imported = 0;
    let alreadyMirrored = 0;
    let malformed = 0;
    let offset = 0;
    while (true) {
        const rows = db
            .prepare(`SELECT * FROM cron_run_logs
         ORDER BY job_id, ts, store_key, seq
         LIMIT ? OFFSET ?`)
            .all(CRON_RUN_LOG_IMPORT_BATCH_SIZE, offset);
        if (rows.length === 0) {
            break;
        }
        offset += rows.length;
        for (const row of rows) {
            const entry = parseLegacyRow(row);
            if (!entry) {
                malformed++;
                continue;
            }
            const key = ordinalKey(entry.jobId, entry.ts);
            const ordinal = (ordinals.get(key) ?? 0) + 1;
            ordinals.set(key, ordinal);
            const identities = mirrored.get(entry.jobId) ?? [];
            if (hasMirroredIdentity(identities, entry.runId, entry.ts)) {
                alreadyMirrored++;
                continue;
            }
            const taskId = `cron-runlog-import:${entry.jobId}:${entry.ts}:${ordinal}`;
            const status = cronRunStatusToTaskStatus(entry);
            insert.run({
                task_id: taskId,
                source_id: entry.jobId,
                child_session_key: entry.sessionKey ?? null,
                run_id: taskId,
                task: entry.jobId,
                status,
                created_at: entry.runAtMs ?? entry.ts,
                started_at: entry.runAtMs ?? null,
                ended_at: entry.ts,
                error: entry.error ?? null,
                terminal_summary: entry.summary ?? null,
                terminal_outcome: status === "succeeded" ? "succeeded" : null,
                detail_json: JSON.stringify(cronRunLogEntryToTaskDetail(entry, { storeKey: row.store_key })),
            });
            imported++;
        }
    }
    db.exec(`
    DROP INDEX IF EXISTS idx_cron_run_logs_store_ts;
    DROP INDEX IF EXISTS idx_cron_run_logs_job_status;
    DROP INDEX IF EXISTS idx_cron_run_logs_delivery;
    DROP TABLE cron_run_logs;
  `);
    const result = { imported, alreadyMirrored, malformed, skipped: false };
    const now = Date.now();
    db.prepare(`INSERT INTO migration_runs (id, started_at, finished_at, status, report_json)
     VALUES (?, ?, ?, 'completed', ?)
     ON CONFLICT(id) DO UPDATE SET
       finished_at = excluded.finished_at,
       status = excluded.status,
       report_json = excluded.report_json`).run(CRON_RUN_LOG_TASK_IMPORT_MIGRATION_ID, now, now, JSON.stringify(result));
    return result;
}
