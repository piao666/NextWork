import { createHash } from "node:crypto";
import { sanitizeConfigAuditRecord } from "../config/io.audit.js";
import { redactSecrets } from "../logging/redact.js";
export function serializePreparedAuditRecords(records) {
    return records.length > 0
        ? `${records.map((record) => JSON.stringify(record.value)).join("\n")}\n`
        : "";
}
function legacyAuditRecordCreatedAt(source, value) {
    const timestamp = source.kind === "config"
        ? value.ts
        : value.timestamp;
    if (typeof timestamp !== "string") {
        return 0;
    }
    const parsed = Date.parse(timestamp);
    return Number.isFinite(parsed) ? parsed : 0;
}
export function prepareLegacyAuditRecords(source, raw, sourceGeneration, sourceOrdinalBase = 0) {
    const records = [];
    const warnings = [];
    for (const [index, line] of raw.split(/\r?\n/u).entries()) {
        const trimmed = line.trim();
        if (!trimmed) {
            continue;
        }
        let parsed;
        try {
            parsed = JSON.parse(trimmed);
        }
        catch (error) {
            warnings.push(`Failed reading ${source.label} record at ${source.sourcePath}:${index + 1}: ${String(error)}`);
            continue;
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            warnings.push(`Skipped non-object ${source.label} record at ${source.sourcePath}:${index + 1}`);
            continue;
        }
        const value = source.kind === "config"
            ? sanitizeConfigAuditRecord(parsed)
            : redactSecrets(parsed);
        const digest = createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
        const recordOrdinal = sourceOrdinalBase + records.length + 1;
        records.push({
            key: `legacy:${source.kind}:${sourceGeneration}:${recordOrdinal}:${digest}`,
            value,
            createdAt: legacyAuditRecordCreatedAt(source, value),
        });
    }
    if (warnings.length > 0) {
        return { ok: false, warnings };
    }
    return {
        ok: true,
        records,
        sanitizedJsonl: serializePreparedAuditRecords(records),
    };
}
