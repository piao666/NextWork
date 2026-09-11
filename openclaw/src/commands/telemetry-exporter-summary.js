import { isRecord } from "@openclaw/normalization-core/record-coerce";
const SIGNALS = ["traces", "metrics", "logs"];
const STATUSES = ["started", "failure", "recovered", "dropped"];
const SAFE_EXPORTER_CODE = /^[A-Za-z0-9_-]{1,120}$/u;
const REASON_LABELS = {
    unsupported_protocol: "unsupported protocol",
    start_failed: "start failed",
    export_failed: "export failed",
    handler_failed: "handler failed",
    emit_failed: "emit failed",
    queue_full: "queue full",
    shutdown_failed: "shutdown failed",
};
function oneOf(value, choices) {
    return typeof value === "string" && choices.includes(value);
}
function parseExporterHealthRecord(value) {
    if (!isRecord(value) ||
        value.type !== "telemetry.exporter" ||
        typeof value.source !== "string" ||
        !SAFE_EXPORTER_CODE.test(value.source) ||
        !oneOf(value.target, SIGNALS) ||
        !oneOf(value.outcome, STATUSES)) {
        return undefined;
    }
    const seq = typeof value.seq === "number" && Number.isFinite(value.seq) ? value.seq : 0;
    const transport = typeof value.transport === "string" && SAFE_EXPORTER_CODE.test(value.transport)
        ? value.transport
        : undefined;
    const reason = typeof value.reason === "string" &&
        (value.reason === "configured" ||
            value.reason === "default_endpoint" ||
            Object.hasOwn(REASON_LABELS, value.reason))
        ? value.reason
        : undefined;
    const ownership = value.mode === "configured" || value.mode === "default_endpoint" ? value.mode : undefined;
    return {
        seq,
        source: value.source,
        signal: value.target,
        status: value.outcome,
        ...(transport ? { transport } : {}),
        ...(reason ? { reason } : {}),
        ...(ownership ? { ownership } : {}),
    };
}
function formatTransport(record) {
    switch (record.transport) {
        case "otlp-http-protobuf":
            return record.ownership === "default_endpoint" || record.reason === "default_endpoint"
                ? "OTLP/HTTP protobuf (dependency default endpoint)"
                : record.ownership === "configured" || record.reason === "configured"
                    ? "OTLP/HTTP protobuf (explicit endpoint)"
                    : "OTLP/HTTP protobuf";
        case "stdout":
            return "stdout";
        case "external-sdk":
            return "external SDK ownership";
        default:
            return record.transport ?? "exporter";
    }
}
function formatReason(record) {
    if (record.status === "started") {
        return undefined;
    }
    if (record.status === "recovered" && record.reason === "export_failed") {
        return "after export failure";
    }
    if (record.status === "recovered" && record.reason === "emit_failed") {
        return "after emit failure";
    }
    return record.reason && Object.hasOwn(REASON_LABELS, record.reason)
        ? REASON_LABELS[record.reason]
        : undefined;
}
/** Builds the redacted exporter-health text shared by Doctor and status --all. */
export function formatTelemetryExporterSummary(snapshot) {
    if (!isRecord(snapshot) || !Array.isArray(snapshot.events)) {
        return null;
    }
    const latest = new Map();
    for (const value of snapshot.events) {
        const record = parseExporterHealthRecord(value);
        if (!record) {
            continue;
        }
        const key = `${record.source}\u0000${record.signal}\u0000${record.transport ?? "unknown"}`;
        const previous = latest.get(key);
        if (!previous || record.seq >= previous.seq) {
            latest.set(key, record);
        }
    }
    const records = [...latest.values()].toSorted((left, right) => {
        const sourceOrder = left.source.localeCompare(right.source);
        if (sourceOrder !== 0) {
            return sourceOrder;
        }
        const signalOrder = SIGNALS.indexOf(left.signal) - SIGNALS.indexOf(right.signal);
        if (signalOrder !== 0) {
            return signalOrder;
        }
        return (left.transport ?? "").localeCompare(right.transport ?? "");
    });
    if (records.length === 0) {
        return null;
    }
    return {
        title: "Telemetry exporters",
        status: records.some((record) => record.status === "failure" || record.status === "dropped")
            ? "warn"
            : "ok",
        lines: records.map((record) => [
            record.source,
            record.signal,
            record.status === "failure" ? "failed" : record.status,
            formatTransport(record),
            formatReason(record),
        ]
            .filter((part) => Boolean(part))
            .join(" · ")),
    };
}
