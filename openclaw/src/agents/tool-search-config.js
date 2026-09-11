import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { MAX_TOOL_SEARCH_RESULTS, } from "./tool-search-types.js";
const DEFAULT_CODE_TIMEOUT_MS = 10000;
const DEFAULT_SEARCH_LIMIT = 8;
const DEFAULT_MAX_SEARCH_LIMIT = 20;
function readToolSearchConfig(config) {
    const tools = isRecord(config?.tools) ? config.tools : undefined;
    const toolSearch = tools?.toolSearch;
    if (toolSearch === true) {
        return { enabled: true };
    }
    if (toolSearch === false) {
        return { enabled: false };
    }
    return isRecord(toolSearch) ? toolSearch : {};
}
function resolveBoolean(value, fallback) {
    return typeof value === "boolean" ? value : fallback;
}
function readInteger(value, fallback) {
    return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}
let toolSearchCodeModeSupportedForTest;
let toolSearchMinCodeTimeoutMsForTest;
export function isToolSearchCodeModeSupported() {
    if (toolSearchCodeModeSupportedForTest !== undefined) {
        return toolSearchCodeModeSupportedForTest;
    }
    // Electron advertises Node flags but process.execPath remains the host binary,
    // so the isolated code child cannot be launched as a plain Node process.
    return (typeof process.versions.electron !== "string" &&
        process.allowedNodeEnvironmentFlags.has("--permission"));
}
function resolveMinCodeTimeoutMs() {
    return toolSearchMinCodeTimeoutMsForTest ?? 1000;
}
export function resolveToolSearchConfig(config) {
    const raw = readToolSearchConfig(config);
    const rawMode = typeof raw.mode === "string" ? raw.mode : "code";
    const requestedMode = rawMode === "tools" || rawMode === "directory" || rawMode === "code" ? rawMode : "code";
    const mode = requestedMode === "code" && !isToolSearchCodeModeSupported() ? "tools" : requestedMode;
    const configured = Object.keys(raw).some((key) => key !== "enabled");
    const maxSearchLimit = Math.max(1, Math.min(MAX_TOOL_SEARCH_RESULTS, readInteger(raw.maxSearchLimit, DEFAULT_MAX_SEARCH_LIMIT)));
    return {
        enabled: resolveBoolean(raw.enabled, configured),
        mode,
        codeTimeoutMs: Math.max(resolveMinCodeTimeoutMs(), Math.min(60000, readInteger(raw.codeTimeoutMs, DEFAULT_CODE_TIMEOUT_MS))),
        searchDefaultLimit: Math.max(1, Math.min(maxSearchLimit, readInteger(raw.searchDefaultLimit, DEFAULT_SEARCH_LIMIT))),
        maxSearchLimit,
    };
}
export function setToolSearchCodeModeSupportedForTest(value) {
    toolSearchCodeModeSupportedForTest = value;
}
export function setToolSearchMinCodeTimeoutMsForTest(value) {
    toolSearchMinCodeTimeoutMsForTest =
        typeof value === "number" && Number.isFinite(value) && value > 0
            ? Math.floor(value)
            : undefined;
}
