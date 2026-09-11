// Shared mechanics for projecting bundle MCP config into provider-owned runners.
import { isRecord } from "../../packages/normalization-core/src/record-coerce.js";
export { isRecord } from "../../packages/normalization-core/src/record-coerce.js";
export function normalizeMcpStringRecord(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const entries = Object.entries(value).filter((entry) => {
        return typeof entry[1] === "string";
    });
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
export function decodeHeaderEnvPlaceholder(value) {
    const match = /^(Bearer )?\${([A-Z0-9_]+)}$/.exec(value);
    return match?.[2] ? { envVar: match[2], bearer: Boolean(match[1]) } : null;
}
const COMMON_STRING_FIELDS = ["command", "cwd", "url"];
export function normalizeBundleMcpServerConfig(server, fields = {}) {
    const next = {};
    for (const field of [...COMMON_STRING_FIELDS, ...(fields.strings ?? [])]) {
        if (typeof server[field] === "string") {
            next[field] = server[field];
        }
    }
    for (const field of fields.booleans ?? []) {
        if (typeof server[field] === "boolean") {
            next[field] = server[field];
        }
    }
    const args = Array.isArray(server.args) && server.args.every((entry) => typeof entry === "string")
        ? [...server.args]
        : undefined;
    if (args) {
        next.args = args;
    }
    const env = normalizeMcpStringRecord(server.env);
    if (env) {
        next.env = env;
    }
    return next;
}
