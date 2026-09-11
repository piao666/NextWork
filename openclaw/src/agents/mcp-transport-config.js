/**
 * Resolves MCP transport command, environment, and timeout configuration.
 */
import { asPositiveFiniteNumber, clampPositiveTimerTimeoutMs, resolvePositiveTimerTimeoutMs, } from "@openclaw/normalization-core/number-coercion";
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { sanitizeForLog } from "../../packages/terminal-core/src/ansi.js";
import { resolveOpenClawMcpTransportAlias } from "../config/mcp-config-normalize.js";
import { createDedupeCache } from "../infra/dedupe.js";
import { logWarn } from "../logger.js";
import { readTrimmedStringAlias } from "../utils/string-readers.js";
import { describeHttpMcpServerLaunchConfig, resolveHttpMcpServerLaunchConfig, } from "./mcp-http.js";
import { describeStdioMcpServerLaunchConfig, resolveStdioMcpServerLaunchConfig, } from "./mcp-stdio.js";
const DEFAULT_CONNECTION_TIMEOUT_MS = 30000;
const DEFAULT_REQUEST_TIMEOUT_MS = 60000;
const MAX_WARNED_DROPPED_STDIO_ENV_KEYS = 4096;
// Warning state spans repeated MCP transport resolutions in one gateway process;
// bounding it means evicted server/env pairs can re-warn instead of growing unbounded.
const warnedDroppedStdioEnvKeys = createDedupeCache({
    ttlMs: 0,
    maxSize: MAX_WARNED_DROPPED_STDIO_ENV_KEYS,
});
function warnDroppedStdioEnvOnce(serverName, key) {
    const logServerName = sanitizeForLog(serverName);
    const logKey = sanitizeForLog(key);
    if (warnedDroppedStdioEnvKeys.check(JSON.stringify([serverName, key]))) {
        return;
    }
    logWarn(`bundle-mcp: server "${logServerName}": env "${logKey}" is blocked for stdio startup safety and was ignored.`);
}
function getPositiveNumber(rawServer, keys) {
    if (!rawServer || typeof rawServer !== "object") {
        return undefined;
    }
    const record = rawServer;
    for (const key of keys) {
        const value = asPositiveFiniteNumber(record[key]);
        if (value !== undefined) {
            return value;
        }
    }
    return undefined;
}
function getConnectionTimeoutMs(rawServer) {
    const milliseconds = getPositiveNumber(rawServer, ["connectionTimeoutMs"]);
    if (milliseconds) {
        return clampPositiveTimerTimeoutMs(milliseconds) ?? DEFAULT_CONNECTION_TIMEOUT_MS;
    }
    return DEFAULT_CONNECTION_TIMEOUT_MS;
}
export function resolveMcpRequestTimeoutMs(rawServer, fallbackMs = DEFAULT_REQUEST_TIMEOUT_MS) {
    const milliseconds = getPositiveNumber(rawServer, ["requestTimeoutMs"]);
    if (milliseconds) {
        return clampPositiveTimerTimeoutMs(milliseconds) ?? DEFAULT_REQUEST_TIMEOUT_MS;
    }
    return resolvePositiveTimerTimeoutMs(fallbackMs, DEFAULT_REQUEST_TIMEOUT_MS);
}
function getBooleanField(rawServer, keys) {
    if (!rawServer || typeof rawServer !== "object") {
        return undefined;
    }
    const record = rawServer;
    for (const key of keys) {
        const value = record[key];
        if (typeof value === "boolean") {
            return value;
        }
    }
    return undefined;
}
function getStringField(rawServer, keys) {
    if (!rawServer || typeof rawServer !== "object") {
        return undefined;
    }
    return readTrimmedStringAlias(rawServer, keys);
}
function getRequestedTransport(rawServer) {
    if (!rawServer ||
        typeof rawServer !== "object" ||
        typeof rawServer.transport !== "string") {
        return "";
    }
    return normalizeLowercaseStringOrEmpty(rawServer.transport);
}
function getRequestedTransportAlias(rawServer) {
    if (!rawServer ||
        typeof rawServer !== "object" ||
        typeof rawServer.type !== "string") {
        return "";
    }
    return resolveOpenClawMcpTransportAlias(rawServer.type) ?? "";
}
function resolveHttpTransportConfig(serverName, rawServer, transportType, logWarnings) {
    const launch = resolveHttpMcpServerLaunchConfig(rawServer, logWarnings
        ? {
            transportType,
            onDroppedHeader: (key) => {
                logWarn(`bundle-mcp: server "${serverName}": header "${key}" has an unsupported value type and was ignored.`);
            },
            onMalformedHeaders: () => {
                logWarn(`bundle-mcp: server "${serverName}": "headers" must be a JSON object; the value was ignored.`);
            },
        }
        : { transportType });
    if (!launch.ok) {
        return null;
    }
    return {
        kind: "http",
        transportType: launch.config.transportType,
        url: launch.config.url,
        headers: launch.config.headers,
        ...(rawServer &&
            typeof rawServer === "object" &&
            rawServer.auth === "oauth"
            ? { auth: "oauth" }
            : {}),
        ...(rawServer &&
            typeof rawServer === "object" &&
            rawServer.oauth &&
            typeof rawServer.oauth === "object" &&
            !Array.isArray(rawServer.oauth)
            ? { oauth: rawServer.oauth }
            : {}),
        ...(getBooleanField(rawServer, ["sslVerify"]) !== undefined
            ? { sslVerify: getBooleanField(rawServer, ["sslVerify"]) }
            : {}),
        ...(getStringField(rawServer, ["clientCert"])
            ? { clientCert: getStringField(rawServer, ["clientCert"]) }
            : {}),
        ...(getStringField(rawServer, ["clientKey"])
            ? { clientKey: getStringField(rawServer, ["clientKey"]) }
            : {}),
        description: describeHttpMcpServerLaunchConfig(launch.config),
        connectionTimeoutMs: getConnectionTimeoutMs(rawServer),
        requestTimeoutMs: resolveMcpRequestTimeoutMs(rawServer),
        supportsParallelToolCalls: getBooleanField(rawServer, ["supportsParallelToolCalls"]) ?? false,
    };
}
/** Resolve one MCP server's launch transport config, or null when unsupported. */
export function resolveMcpTransportConfig(serverName, rawServer, options) {
    const logWarnings = options?.logWarnings !== false;
    const requestedTransport = getRequestedTransport(rawServer);
    const requestedTransportAlias = requestedTransport ? "" : getRequestedTransportAlias(rawServer);
    const effectiveTransport = requestedTransport || requestedTransportAlias;
    const stdioLaunch = resolveStdioMcpServerLaunchConfig(rawServer, logWarnings
        ? {
            onDroppedEnv: (key) => {
                warnDroppedStdioEnvOnce(serverName, key);
            },
        }
        : undefined);
    if (stdioLaunch.ok) {
        // A command-bearing server is always treated as stdio even when HTTP-ish
        // aliases are present, matching existing MCP config precedence.
        return {
            kind: "stdio",
            transportType: "stdio",
            command: stdioLaunch.config.command,
            args: stdioLaunch.config.args,
            env: stdioLaunch.config.env,
            cwd: stdioLaunch.config.cwd,
            description: describeStdioMcpServerLaunchConfig(stdioLaunch.config),
            connectionTimeoutMs: getConnectionTimeoutMs(rawServer),
            requestTimeoutMs: resolveMcpRequestTimeoutMs(rawServer),
            supportsParallelToolCalls: getBooleanField(rawServer, ["supportsParallelToolCalls"]) ?? false,
        };
    }
    if (effectiveTransport &&
        effectiveTransport !== "sse" &&
        effectiveTransport !== "streamable-http") {
        if (logWarnings) {
            logWarn(`bundle-mcp: skipped server "${sanitizeForLog(serverName)}" because transport "${sanitizeForLog(effectiveTransport)}" is not supported.`);
        }
        return null;
    }
    if (effectiveTransport === "streamable-http") {
        const httpTransport = resolveHttpTransportConfig(serverName, rawServer, "streamable-http", logWarnings);
        if (httpTransport) {
            return httpTransport;
        }
    }
    const sseTransport = resolveHttpTransportConfig(serverName, rawServer, "sse", logWarnings);
    if (sseTransport) {
        return sseTransport;
    }
    const httpLaunch = resolveHttpMcpServerLaunchConfig(rawServer);
    const httpReason = httpLaunch.ok ? "not an HTTP MCP server" : httpLaunch.reason;
    if (logWarnings) {
        logWarn(`bundle-mcp: skipped server "${sanitizeForLog(serverName)}" because ${stdioLaunch.reason} and ${httpReason}.`);
    }
    return null;
}
