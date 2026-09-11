/** Combined session MCP runtime facade for static + requester partitions. */
import { racePromiseWithAbortSignal } from "../infra/abort-signal.js";
import { getSessionMcpRequestSignal } from "./agent-bundle-mcp-request-context.js";
const COMBINED_SESSION_MCP_RUNTIME = Symbol.for("openclaw.combinedSessionMcpRuntime");
function compareCatalogTools(left, right) {
    return (left.safeServerName.localeCompare(right.safeServerName) ||
        left.toolName.localeCompare(right.toolName) ||
        left.serverName.localeCompare(right.serverName));
}
export function isCombinedSessionMcpRuntime(runtime) {
    return runtime[COMBINED_SESSION_MCP_RUNTIME] !== undefined;
}
/**
 * Merge catalogs from static + requester partitions.
 * Safe names are precomputed from the full declared set, so no re-suffix is needed.
 */
export function mergeMcpToolCatalogs(catalogs) {
    const servers = {};
    const tools = [];
    const policyTools = [];
    const sessionDeniedTools = [];
    const diagnostics = [];
    for (const catalog of catalogs) {
        for (const [serverName, server] of Object.entries(catalog.servers).toSorted(([a], [b]) => a.localeCompare(b))) {
            servers[serverName] = server;
        }
        tools.push(...catalog.tools);
        policyTools.push(...(catalog.policyTools ?? [...catalog.tools, ...(catalog.sessionDeniedTools ?? [])]));
        if (catalog.sessionDeniedTools) {
            sessionDeniedTools.push(...catalog.sessionDeniedTools);
        }
        if (catalog.diagnostics) {
            diagnostics.push(...catalog.diagnostics);
        }
    }
    tools.sort(compareCatalogTools);
    policyTools.sort(compareCatalogTools);
    sessionDeniedTools.sort(compareCatalogTools);
    return {
        version: 1,
        generatedAt: Math.max(0, ...catalogs.map((catalog) => catalog.generatedAt)),
        servers,
        tools,
        ...(policyTools.length > 0 ? { policyTools } : {}),
        ...(sessionDeniedTools.length > 0 ? { sessionDeniedTools } : {}),
        ...(diagnostics.length > 0 ? { diagnostics } : {}),
    };
}
export function createCombinedSessionMcpRuntime(params) {
    if (params.parts.length === 1) {
        return params.parts[0];
    }
    const parts = params.parts;
    let lastUsedAt = Math.max(...parts.map((part) => part.lastUsedAt));
    let cachedCatalog = null;
    let mergedSourceCatalogs = null;
    let catalogInFlight;
    const serverOwner = new Map();
    const requesterConnect = parts.find((part) => part.requesterConnect)?.requesterConnect;
    const rememberServerOwners = (catalog, owner) => {
        for (const serverName of Object.keys(catalog.servers)) {
            serverOwner.set(serverName, owner);
        }
    };
    // Parts invalidate their own catalogs on tools/list_changed by replacing or
    // clearing the cached object. Identity-compare against what was merged so the
    // facade re-merges instead of serving a stale combined catalog.
    const cachedCatalogIsCurrent = () => cachedCatalog !== null &&
        mergedSourceCatalogs !== null &&
        parts.every((part, index) => part.peekCatalog() === mergedSourceCatalogs?.[index]);
    const loadCatalog = async () => {
        if (cachedCatalog && !cachedCatalog.diagnostics?.length && cachedCatalogIsCurrent()) {
            return cachedCatalog;
        }
        if (catalogInFlight) {
            return catalogInFlight;
        }
        const inFlight = (async () => {
            const catalogs = await Promise.all(parts.map((part) => part.getCatalog()));
            if (cachedCatalog &&
                mergedSourceCatalogs?.every((source, index) => source === catalogs[index])) {
                return cachedCatalog;
            }
            serverOwner.clear();
            for (let index = 0; index < parts.length; index += 1) {
                rememberServerOwners(catalogs[index], parts[index]);
            }
            mergedSourceCatalogs = catalogs;
            cachedCatalog = mergeMcpToolCatalogs(catalogs);
            return cachedCatalog;
        })();
        catalogInFlight = inFlight;
        try {
            return await inFlight;
        }
        finally {
            if (catalogInFlight === inFlight) {
                catalogInFlight = undefined;
            }
        }
    };
    // Fresh combined facades have an empty owner map until the catalog is loaded.
    // Share one in-flight getCatalog so concurrent tool/resource calls do not fan out.
    const ownerForServer = async (serverName) => {
        const signal = getSessionMcpRequestSignal();
        signal?.throwIfAborted();
        if (serverOwner.size === 0) {
            await racePromiseWithAbortSignal(loadCatalog(), signal);
        }
        const owner = serverOwner.get(serverName);
        if (owner) {
            return owner;
        }
        throw new Error(`bundle-mcp server "${serverName}" is not connected`);
    };
    const combined = {
        [COMBINED_SESSION_MCP_RUNTIME]: true,
        managedParts: parts,
        sessionId: params.sessionId,
        sessionKey: params.sessionKey,
        workspaceDir: params.workspaceDir,
        agentDir: params.agentDir,
        configFingerprint: parts.map((part) => part.configFingerprint).join(":"),
        ...(requesterConnect ? { requesterConnect } : {}),
        isRequesterScopedServer(serverName) {
            // Owner map is populated by the catalog load that exposed the tool.
            return serverOwner.get(serverName)?.requesterScope !== undefined;
        },
        mcpAppsEnabled: parts.some((part) => part.mcpAppsEnabled === true),
        createdAt: Math.min(...parts.map((part) => part.createdAt)),
        get lastUsedAt() {
            return lastUsedAt;
        },
        get activeLeases() {
            return parts.reduce((sum, part) => sum + (part.activeLeases ?? 0), 0);
        },
        acquireLease() {
            const releases = parts.map((part) => part.acquireLease?.());
            let released = false;
            return () => {
                if (released) {
                    return;
                }
                released = true;
                for (const release of releases) {
                    release?.();
                }
            };
        },
        getCatalog: loadCatalog,
        peekCatalog() {
            if (cachedCatalog && cachedCatalogIsCurrent()) {
                return cachedCatalog;
            }
            const peeked = parts.map((part) => part.peekCatalog());
            if (peeked.some((catalog) => catalog === null)) {
                return null;
            }
            return mergeMcpToolCatalogs(peeked);
        },
        getServerRequestTimeoutMs(serverName) {
            return serverOwner.get(serverName)?.getServerRequestTimeoutMs?.(serverName);
        },
        markUsed() {
            lastUsedAt = Date.now();
            for (const part of parts) {
                part.markUsed();
            }
        },
        async callTool(serverName, toolName, input) {
            return await (await ownerForServer(serverName)).callTool(serverName, toolName, input);
        },
        async listTools(serverName, requestParams) {
            const owner = await ownerForServer(serverName);
            if (!owner.listTools) {
                throw new Error(`bundle-mcp server "${serverName}" does not support listTools`);
            }
            return await owner.listTools(serverName, requestParams);
        },
        async listResources(serverName, options) {
            const owner = await ownerForServer(serverName);
            if (!owner.listResources) {
                throw new Error(`bundle-mcp server "${serverName}" does not support listResources`);
            }
            return await owner.listResources(serverName, options);
        },
        async readResource(serverName, uri, options) {
            const owner = await ownerForServer(serverName);
            if (!owner.readResource) {
                throw new Error(`bundle-mcp server "${serverName}" does not support readResource`);
            }
            return await owner.readResource(serverName, uri, options);
        },
        async listResourceTemplates(serverName, requestParams) {
            const owner = await ownerForServer(serverName);
            if (!owner.listResourceTemplates) {
                throw new Error(`bundle-mcp server "${serverName}" does not support listResourceTemplates`);
            }
            return await owner.listResourceTemplates(serverName, requestParams);
        },
        async listPrompts(serverName) {
            const owner = await ownerForServer(serverName);
            if (!owner.listPrompts) {
                throw new Error(`bundle-mcp server "${serverName}" does not support listPrompts`);
            }
            return await owner.listPrompts(serverName);
        },
        async getPrompt(serverName, name, args) {
            const owner = await ownerForServer(serverName);
            if (!owner.getPrompt) {
                throw new Error(`bundle-mcp server "${serverName}" does not support getPrompt`);
            }
            return await owner.getPrompt(serverName, name, args);
        },
        async dispose() {
            await Promise.allSettled(parts.map((part) => part.dispose()));
        },
    };
    return combined;
}
