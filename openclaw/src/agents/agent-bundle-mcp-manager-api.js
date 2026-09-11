/** Module-level session MCP runtime manager entry APIs. */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
import { createSessionMcpRuntimeManager } from "./agent-bundle-mcp-manager.js";
import { SESSION_MCP_RUNTIME_MANAGER_KEY } from "./agent-bundle-mcp-runtime-shared.js";
function getSessionMcpRuntimeManager() {
    return resolveGlobalSingleton(SESSION_MCP_RUNTIME_MANAGER_KEY, createSessionMcpRuntimeManager);
}
function peekSessionMcpRuntimeManager() {
    const globalStore = globalThis;
    return Object.hasOwn(globalStore, SESSION_MCP_RUNTIME_MANAGER_KEY)
        ? globalStore[SESSION_MCP_RUNTIME_MANAGER_KEY]
        : undefined;
}
export async function getOrCreateSessionMcpRuntime(params) {
    return await getSessionMcpRuntimeManager().getOrCreate(params);
}
/**
 * Requester-scoped MCP runtime only (no static partition).
 * Shared-thread harnesses use this so static MCP stays harness-native.
 */
export async function getOrCreateRequesterScopedMcpRuntime(params) {
    return await getSessionMcpRuntimeManager().getOrCreateRequesterScoped(params);
}
export function rememberAdvertisedScopedMcpCatalog(handle, catalog) {
    getSessionMcpRuntimeManager().rememberAdvertisedScopedCatalog(handle, catalog);
}
export function getAdvertisedScopedMcpCatalog(sessionId) {
    return getSessionMcpRuntimeManager().getAdvertisedScopedCatalog(sessionId);
}
/** Looks up an existing session MCP runtime without creating it or connecting transports. */
export function peekSessionMcpRuntime(params) {
    const sessionId = normalizeOptionalString(params.sessionId);
    const sessionKey = normalizeOptionalString(params.sessionKey);
    return peekSessionMcpRuntimeManager()?.peekSession({
        ...(sessionId ? { sessionId } : {}),
        ...(sessionKey ? { sessionKey } : {}),
    });
}
async function disposeSessionMcpRuntime(sessionId) {
    await getSessionMcpRuntimeManager().disposeSession(sessionId);
}
export async function retireSessionMcpRuntime(params) {
    const sessionId = normalizeOptionalString(params.sessionId);
    if (!sessionId) {
        return false;
    }
    const manager = getSessionMcpRuntimeManager();
    const retainAcrossReuse = params.preserveActiveLeases === true && params.retainAcrossReuse === true;
    // Aggregate leases across static + all requester-scoped parts so preserveActiveLeases
    // does not miss a leased scoped runtime while peeking only the bare session key.
    if (params.preserveActiveLeases === true) {
        manager.deferRetirement(sessionId, {
            retainAcrossReuse,
        });
        if (manager.totalActiveLeasesForSession(sessionId) > 0) {
            return true;
        }
    }
    try {
        if (retainAcrossReuse) {
            await manager.completeDeferredRetirement(sessionId);
            return true;
        }
        await disposeSessionMcpRuntime(sessionId);
        return true;
    }
    catch (error) {
        params.onError?.(error, sessionId, params.reason);
        return false;
    }
}
/** Completes a one-shot retirement after its final run, view, or request lease releases. */
export async function completeDeferredSessionMcpRuntimeRetirement(runtime) {
    return await getSessionMcpRuntimeManager().completeDeferredRetirement(runtime.sessionId, runtime);
}
export async function retireSessionMcpRuntimeForSessionKey(params) {
    const sessionKey = normalizeOptionalString(params.sessionKey);
    if (!sessionKey) {
        return false;
    }
    const sessionId = getSessionMcpRuntimeManager().resolveSessionId(sessionKey);
    return await retireSessionMcpRuntime({
        sessionId,
        reason: params.reason,
        preserveActiveLeases: params.preserveActiveLeases,
        onError: params.onError,
    });
}
export async function disposeAllSessionMcpRuntimes() {
    await getSessionMcpRuntimeManager().disposeAll();
}
export function getSessionMcpRuntimeManagerForTesting() {
    return getSessionMcpRuntimeManager();
}
