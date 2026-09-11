/** Session MCP config loading, filtering, and catalog fingerprints. */
import crypto from "node:crypto";
import { logWarn } from "../logger.js";
import { assignSafeServerNames } from "./agent-bundle-mcp-names.js";
import { loadEmbeddedAgentMcpConfig } from "./embedded-agent-mcp.js";
import { partitionMcpServersByConnectionScope, redactMcpServersForFingerprint, } from "./mcp-connection-resolver.js";
function digestSafeServerNameAssignments(safeServerNamesByServer) {
    if (!safeServerNamesByServer || safeServerNamesByServer.size === 0) {
        return undefined;
    }
    return Object.fromEntries([...safeServerNamesByServer.entries()].toSorted(([a], [b]) => a.localeCompare(b)));
}
function digestMcpToolDenials(value) {
    const entries = Object.entries(value ?? {})
        .map(([serverName, toolNames]) => [
        serverName,
        [...new Set(toolNames)].toSorted((left, right) => left.localeCompare(right)),
    ])
        .filter(([, toolNames]) => toolNames.length > 0)
        .toSorted(([left], [right]) => left.localeCompare(right));
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
function createCatalogFingerprint(params) {
    // Session MCP fingerprints only invalidate in-memory runtime catalogs.
    // Algorithm changes can cause one cache miss, but no persisted state migration.
    // Per-user url/headers never enter this hash (see redactMcpServersForFingerprint).
    return crypto.createHash("sha256").update(JSON.stringify(params)).digest("hex");
}
function filterMcpServers(mcpServers, options) {
    if (!options?.includeServerNames && !options?.excludeServerNames) {
        return mcpServers;
    }
    const filtered = {};
    for (const [serverName, rawServer] of Object.entries(mcpServers)) {
        if (options.includeServerNames && !options.includeServerNames.has(serverName)) {
            continue;
        }
        if (options.excludeServerNames?.has(serverName)) {
            continue;
        }
        filtered[serverName] = rawServer;
    }
    return filtered;
}
export function loadSessionMcpConfig(params) {
    const loaded = params.loaded ??
        loadEmbeddedAgentMcpConfig({
            workspaceDir: params.workspaceDir,
            cfg: params.cfg,
            manifestRegistry: params.manifestRegistry,
            toolOverrides: params.toolOverrides,
        });
    if (params.logDiagnostics !== false) {
        for (const diagnostic of loaded.diagnostics) {
            logWarn(`bundle-mcp: ${diagnostic.pluginId}: ${diagnostic.message}`);
        }
    }
    const safeServerNames = digestSafeServerNameAssignments(params.safeServerNamesByServer);
    const mcpAppsEnabled = params.cfg?.mcp?.apps?.enabled === true;
    const mcpToolsDeny = digestMcpToolDenials(params.toolOverrides?.mcpToolsDeny);
    const mcpServers = filterMcpServers(loaded.mcpServers, {
        includeServerNames: params.includeServerNames,
        excludeServerNames: params.excludeServerNames,
    });
    const prepareDataDirsByServer = Object.fromEntries(Object.entries(loaded.prepareDataDirsByServer ?? {}).filter(([serverName]) => Object.hasOwn(mcpServers, serverName)));
    const fingerprintServers = params.redactConnectionServerNames?.size
        ? redactMcpServersForFingerprint(mcpServers, params.redactConnectionServerNames)
        : mcpServers;
    const result = {
        loaded: {
            ...loaded,
            mcpServers,
            // Launch ownership is not serialized or fingerprinted; the injected env path already
            // participates in the server fingerprint and this sidecar only authorizes mkdir.
            prepareDataDirsByServer,
        },
        fingerprint: createCatalogFingerprint({
            servers: fingerprintServers,
            mcpAppsEnabled,
            ...(safeServerNames ? { safeServerNames } : {}),
            mcpToolsDeny,
        }),
    };
    // Launch normalization is session-owned; never expose cached package facts or user config.
    return structuredClone(result);
}
/**
 * Loads enabled MCP config metadata for a session without creating runtimes,
 * connecting transports, or issuing MCP tools/list requests.
 */
export function resolveSessionMcpConfigSummary(params) {
    const { loaded, fingerprint } = loadSessionMcpConfig({
        workspaceDir: params.workspaceDir,
        cfg: params.cfg,
        logDiagnostics: false,
        manifestRegistry: params.manifestRegistry,
        toolOverrides: params.toolOverrides,
    });
    const serverNames = Object.keys(loaded.mcpServers).toSorted((a, b) => a.localeCompare(b));
    if (serverNames.length === 0) {
        return { fingerprint, serverNames };
    }
    // Mirror getOrCreate: the bare-keyed runtime folds full-set safe names into
    // its fingerprint and excludes requester-scoped servers from its partition.
    // Compare apples-to-apples or tools.effective reports stale-config forever.
    const safeServerNamesByServer = assignSafeServerNames(Object.keys(loaded.mcpServers));
    const { requesterScopedServerNames } = partitionMcpServersByConnectionScope(loaded.mcpServers);
    const { fingerprint: bareRuntimeFingerprint } = loadSessionMcpConfig({
        workspaceDir: params.workspaceDir,
        cfg: params.cfg,
        logDiagnostics: false,
        manifestRegistry: params.manifestRegistry,
        toolOverrides: params.toolOverrides,
        ...(requesterScopedServerNames.length > 0
            ? { excludeServerNames: new Set(requesterScopedServerNames) }
            : {}),
        safeServerNamesByServer,
    });
    return { fingerprint: bareRuntimeFingerprint, serverNames };
}
/** Reads the enabled static MCP server set without opening transports or listing tools. */
export function resolveStaticSessionMcpServerNames(params) {
    const { loaded } = loadSessionMcpConfig({
        ...params,
        logDiagnostics: false,
    });
    const { staticServers } = partitionMcpServersByConnectionScope(loaded.mcpServers);
    return Object.keys(staticServers).toSorted((left, right) => left.localeCompare(right));
}
