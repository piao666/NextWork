import { parseStrictPositiveInteger } from "@openclaw/normalization-core/number-coercion";
import { parseTcpEndpoint } from "./ports-netstat.js";
function parseLsofListenerFieldRecords(output) {
    const records = [];
    let processFields = {};
    let processLines = [];
    let fileLines = [];
    for (const rawLine of output.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) {
            continue;
        }
        if (line.startsWith("p")) {
            const pid = parseStrictPositiveInteger(line.slice(1));
            processFields = pid !== undefined ? { pid } : {};
            processLines = [line];
            fileLines = [];
            continue;
        }
        if (line.startsWith("c")) {
            processFields.command = line.slice(1);
            processLines.push(line);
            continue;
        }
        if (line.startsWith("f")) {
            fileLines = [line];
            continue;
        }
        if (line.startsWith("n")) {
            records.push({
                listener: { ...processFields, address: line.slice(1) },
                detail: [...processLines, ...fileLines, line].join("\n"),
            });
            fileLines = [];
        }
    }
    return records;
}
function parseLsofListenerPort(address) {
    const normalized = address
        ?.replace(/^tcp\s+/i, "")
        .replace(/\s*\([^)]*\)\s*$/i, "")
        .trim();
    if (!normalized || normalized.includes("->")) {
        return null;
    }
    return parseTcpEndpoint(normalized)?.port ?? null;
}
export function parseLsofListenerRecordsByPort(output) {
    const recordsByPort = new Map();
    for (const record of parseLsofListenerFieldRecords(output)) {
        const port = parseLsofListenerPort(record.listener.address);
        if (port === null) {
            continue;
        }
        const records = recordsByPort.get(port) ?? [];
        records.push(record);
        recordsByPort.set(port, records);
    }
    return recordsByPort;
}
function listenerIdentity(listener) {
    return `${listener.pid ?? ""}\0${listener.command ?? ""}\0${listener.address ?? ""}`;
}
export function readLsofListenersForPort(recordsByPort, port) {
    const records = recordsByPort.get(port) ?? [];
    const seen = new Set();
    const listeners = [];
    const detailLines = [];
    for (const record of records) {
        const key = listenerIdentity(record.listener);
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        listeners.push(record.listener);
        detailLines.push(record.detail);
    }
    return { listeners, detail: detailLines.join("\n") || undefined };
}
