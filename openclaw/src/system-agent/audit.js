// OpenClaw audit helpers persist approved local-state changes.
import { randomUUID } from "node:crypto";
import { createSqliteAuditRecordStore } from "../infra/sqlite-audit-record-store.js";
import { redactSecrets } from "../logging/redact.js";
export const SYSTEM_AGENT_AUDIT_SCOPE = "system-agent-audit";
export const SYSTEM_AGENT_AUDIT_MAX_ENTRIES = 50000;
export const SYSTEM_AGENT_AUDIT_STORE_LABEL = "SQLite diagnostic_events/system-agent-audit state (latest 50000 rows)";
function openSystemAgentAuditStore(env) {
    return createSqliteAuditRecordStore({
        scope: SYSTEM_AGENT_AUDIT_SCOPE,
        maxEntries: SYSTEM_AGENT_AUDIT_MAX_ENTRIES,
        ...(env ? { env } : {}),
    });
}
/** Append one OpenClaw audit entry and return its SQLite owner label. */
export async function appendSystemAgentAuditEntry(entry, opts = {}) {
    const record = redactSecrets({
        timestamp: new Date().toISOString(),
        ...entry,
    });
    openSystemAgentAuditStore(opts.env).register(`${record.timestamp}:${randomUUID()}`, record, Date.parse(record.timestamp));
    return SYSTEM_AGENT_AUDIT_STORE_LABEL;
}
