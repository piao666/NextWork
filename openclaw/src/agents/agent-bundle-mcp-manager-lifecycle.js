/** Session MCP runtime manager lifecycle: maps, idle sweep, dispose, advertised catalog. */
import { logWarn } from "../logger.js";
import { DEFAULT_SESSION_MCP_RUNTIME_IDLE_TTL_MS, SESSION_MCP_MAX_IDLE_REQUESTER_RUNTIMES, SESSION_MCP_RUNTIME_SWEEP_INTERVAL_MS, } from "./agent-bundle-mcp-runtime-shared.js";
function parseRuntimeCacheSessionId(runtimeKey) {
    if (!runtimeKey.startsWith("{")) {
        return runtimeKey;
    }
    try {
        const parsed = JSON.parse(runtimeKey);
        return typeof parsed.sessionId === "string" ? parsed.sessionId : runtimeKey;
    }
    catch {
        return runtimeKey;
    }
}
export function createSessionMcpRuntimeManagerStore(opts, createSessionMcpRuntime) {
    return {
        // Keys are bare sessionId for static runtimes, or requester composite JSON keys.
        runtimesBySessionId: new Map(),
        sessionIdBySessionKey: new Map(),
        deferredRetirementSessionIds: new Set(),
        requiredRetirementSessionIds: new Set(),
        // Manager-side only: connection hash + resolve time. Never stores raw url/headers.
        connectionMetaByRuntimeKey: new Map(),
        /**
         * Session-stable advertised catalogs for requester-scoped servers.
         * Keyed by sessionId → serverName. Specs must not vary per sender or shared
         * Codex threads rotate (dynamicToolsFingerprint churn).
         */
        advertisedScopedCatalogBySessionId: new Map(),
        /**
         * Per-runtimeKey serialization for requester resolve+install and dispose.
         * Sections never overlap for one key, so a slow resolve cannot clobber a newer install.
         * Entries are removed when their chain drains.
         */
        requesterWorkChains: new Map(),
        createRuntime: opts.createRuntime ?? createSessionMcpRuntime,
        now: opts.now ?? Date.now,
        // Static bare-sessionId create dedup only. Requester keys use requesterWorkChains exclusively.
        createInFlight: new Map(),
        idleSweepIntervalMs: opts.idleSweepIntervalMs ?? SESSION_MCP_RUNTIME_SWEEP_INTERVAL_MS,
        maxIdleRequesterRuntimes: opts.maxIdleRequesterRuntimesPerSession ?? SESSION_MCP_MAX_IDLE_REQUESTER_RUNTIMES,
        enableIdleSweepTimer: opts.enableIdleSweepTimer !== false,
        idleSweepTimer: undefined,
        idleSweepInFlight: undefined,
    };
}
function scopedCatalogToolsSignature(tools) {
    return JSON.stringify(tools.map((tool) => [
        tool.serverName,
        tool.safeServerName,
        tool.toolName,
        tool.title ?? "",
        tool.description ?? "",
        tool.fallbackDescription,
        tool.inputSchema,
        tool.uiResourceUri ?? "",
        tool.uiVisibility ?? null,
    ]));
}
export function createSessionMcpRuntimeManagerLifecycle(store) {
    const forgetSessionKeysForSessionId = (sessionId) => {
        for (const [sessionKey, mappedSessionId] of store.sessionIdBySessionKey.entries()) {
            if (mappedSessionId === sessionId) {
                store.sessionIdBySessionKey.delete(sessionKey);
            }
        }
    };
    const runtimeKeysForSessionId = (sessionId) => {
        const keys = [];
        for (const [runtimeKey, runtime] of store.runtimesBySessionId.entries()) {
            if (runtime.sessionId === sessionId) {
                keys.push(runtimeKey);
            }
        }
        return keys;
    };
    const totalActiveLeasesForSessionId = (sessionId) => {
        let total = 0;
        for (const runtimeKey of runtimeKeysForSessionId(sessionId)) {
            total += store.runtimesBySessionId.get(runtimeKey)?.activeLeases ?? 0;
        }
        return total;
    };
    const runExclusiveOnRuntimeKey = (runtimeKey, work) => {
        const previous = store.requesterWorkChains.get(runtimeKey) ?? Promise.resolve();
        const run = previous.catch(() => undefined).then(() => work());
        const settled = run.then(() => undefined, () => undefined);
        store.requesterWorkChains.set(runtimeKey, settled);
        void settled.finally(() => {
            if (store.requesterWorkChains.get(runtimeKey) === settled) {
                store.requesterWorkChains.delete(runtimeKey);
            }
        });
        return run;
    };
    const sweepIdleRuntimes = async () => {
        const nowMs = store.now();
        const expired = [];
        for (const [runtimeKey, runtime] of store.runtimesBySessionId.entries()) {
            if ((runtime.activeLeases ?? 0) > 0) {
                continue;
            }
            if (nowMs - runtime.lastUsedAt < DEFAULT_SESSION_MCP_RUNTIME_IDLE_TTL_MS) {
                continue;
            }
            store.runtimesBySessionId.delete(runtimeKey);
            store.connectionMetaByRuntimeKey.delete(runtimeKey);
            expired.push(runtime);
        }
        const touchedSessionIds = new Set(expired.map((runtime) => runtime.sessionId));
        for (const sessionId of touchedSessionIds) {
            if (runtimeKeysForSessionId(sessionId).length === 0) {
                store.deferredRetirementSessionIds.delete(sessionId);
                forgetSessionKeysForSessionId(sessionId);
            }
        }
        await Promise.allSettled(expired.map((runtime) => runtime.dispose()));
        return expired.length;
    };
    /**
     * A busy shared channel can otherwise accumulate one live scoped runtime per
     * sender until the idle TTL fires. Evict LRU zero-lease requester runtimes
     * beyond the cap; leased runtimes and the bare static runtime never evict.
     */
    const enforceRequesterRuntimeCap = async (sessionId, keepRuntimeKey) => {
        const requesterKeys = runtimeKeysForSessionId(sessionId).filter((runtimeKey) => runtimeKey !== sessionId);
        const overflow = requesterKeys.length - store.maxIdleRequesterRuntimes;
        if (overflow <= 0) {
            return;
        }
        const evictable = requesterKeys
            .filter((runtimeKey) => runtimeKey !== keepRuntimeKey)
            .map((runtimeKey) => ({
            runtimeKey,
            runtime: store.runtimesBySessionId.get(runtimeKey),
        }))
            .filter((entry) => entry.runtime !== undefined && (entry.runtime.activeLeases ?? 0) === 0)
            .toSorted((a, b) => a.runtime.lastUsedAt - b.runtime.lastUsedAt)
            .slice(0, overflow);
        for (const { runtimeKey, runtime } of evictable) {
            // Serialize with in-flight work on that key so eviction cannot clobber a
            // concurrent reuse or install for the same requester.
            await runExclusiveOnRuntimeKey(runtimeKey, async () => {
                const current = store.runtimesBySessionId.get(runtimeKey);
                if (current !== runtime || (current.activeLeases ?? 0) > 0) {
                    return;
                }
                store.runtimesBySessionId.delete(runtimeKey);
                store.connectionMetaByRuntimeKey.delete(runtimeKey);
                await current.dispose();
            });
        }
    };
    const queueIdleSweep = () => {
        if (store.idleSweepInFlight) {
            return;
        }
        store.idleSweepInFlight = sweepIdleRuntimes()
            .then(() => undefined)
            .catch((error) => {
            logWarn(`bundle-mcp: idle runtime sweep failed: ${String(error)}`);
        })
            .finally(() => {
            store.idleSweepInFlight = undefined;
        });
    };
    const ensureIdleSweepTimer = () => {
        if (!store.enableIdleSweepTimer || store.idleSweepIntervalMs <= 0 || store.idleSweepTimer) {
            return;
        }
        store.idleSweepTimer = setInterval(queueIdleSweep, store.idleSweepIntervalMs);
        store.idleSweepTimer.unref?.();
    };
    const clearIdleSweepTimer = () => {
        if (!store.idleSweepTimer) {
            return;
        }
        clearInterval(store.idleSweepTimer);
        store.idleSweepTimer = undefined;
    };
    const disposeRuntimeKeyNow = async (runtimeKey) => {
        const inFlight = store.createInFlight.get(runtimeKey);
        const runtime = store.runtimesBySessionId.get(runtimeKey);
        // Revoke publication before yielding. The captured producer disposes its own
        // late result, while a newly admitted replacement keeps its maps and claim.
        store.createInFlight.delete(runtimeKey);
        store.runtimesBySessionId.delete(runtimeKey);
        store.connectionMetaByRuntimeKey.delete(runtimeKey);
        try {
            await runtime?.dispose();
        }
        finally {
            await inFlight?.promise.catch(() => undefined);
        }
    };
    const disposeRuntimeKeys = async (runtimeKeys) => {
        // Keep requester chains owned until teardown runs; clearing them early lets
        // replacement installs overlap the resolve/install work being drained.
        await Promise.allSettled([...runtimeKeys].map((runtimeKey) => runtimeKey.startsWith("{")
            ? runExclusiveOnRuntimeKey(runtimeKey, () => disposeRuntimeKeyNow(runtimeKey))
            : disposeRuntimeKeyNow(runtimeKey)));
    };
    const disposeManagedSession = async (sessionId, opts) => {
        store.deferredRetirementSessionIds.delete(sessionId);
        if (opts?.preserveRequiredRetirement !== true) {
            store.requiredRetirementSessionIds.delete(sessionId);
        }
        store.advertisedScopedCatalogBySessionId.delete(sessionId);
        const runtimeKeys = new Set(runtimeKeysForSessionId(sessionId));
        for (const runtimeKey of store.createInFlight.keys()) {
            if (parseRuntimeCacheSessionId(runtimeKey) === sessionId) {
                runtimeKeys.add(runtimeKey);
            }
        }
        for (const runtimeKey of store.requesterWorkChains.keys()) {
            if (parseRuntimeCacheSessionId(runtimeKey) === sessionId) {
                runtimeKeys.add(runtimeKey);
            }
        }
        forgetSessionKeysForSessionId(sessionId);
        await disposeRuntimeKeys(runtimeKeys);
    };
    const rememberAdvertisedScopedCatalog = (handle, catalog) => {
        const { runtime, advertisedCatalogConfigFingerprint } = handle;
        // An older requester may finish after reconciliation; reject its catalog
        // instead of allowing stale tools to repopulate the session cache.
        const entry = store.advertisedScopedCatalogBySessionId.get(runtime.sessionId);
        if (entry?.configFingerprint !== advertisedCatalogConfigFingerprint) {
            return;
        }
        const toolsByServerName = new Map();
        for (const tool of catalog.tools) {
            const list = toolsByServerName.get(tool.serverName) ?? [];
            list.push(tool);
            toolsByServerName.set(tool.serverName, list);
        }
        for (const [serverName, server] of Object.entries(catalog.servers)) {
            const tools = (toolsByServerName.get(serverName) ?? []).toSorted((a, b) => a.toolName.localeCompare(b.toolName));
            const signature = scopedCatalogToolsSignature(tools);
            // Identity compare: overwrite only when the listed tool surface changes.
            if (entry.signaturesByServer.get(serverName) === signature) {
                continue;
            }
            entry.servers.set(serverName, server);
            entry.toolsByServer.set(serverName, tools);
            entry.signaturesByServer.set(serverName, signature);
        }
    };
    const getAdvertisedScopedCatalog = (sessionId) => {
        const entry = store.advertisedScopedCatalogBySessionId.get(sessionId);
        if (!entry || entry.servers.size === 0) {
            return null;
        }
        const servers = {};
        const tools = [];
        for (const serverName of [...entry.servers.keys()].toSorted((a, b) => a.localeCompare(b))) {
            servers[serverName] = entry.servers.get(serverName);
            tools.push(...(entry.toolsByServer.get(serverName) ?? []));
        }
        tools.sort((a, b) => {
            const serverOrder = a.safeServerName.localeCompare(b.safeServerName);
            if (serverOrder !== 0) {
                return serverOrder;
            }
            return a.toolName.localeCompare(b.toolName);
        });
        return {
            version: 1,
            generatedAt: store.now(),
            servers,
            tools,
        };
    };
    const reconcileAdvertisedScopedCatalogConfig = (sessionId, fingerprint, preparePublication) => {
        const current = store.advertisedScopedCatalogBySessionId.get(sessionId);
        if (current?.configFingerprint === fingerprint || (!current && !preparePublication)) {
            return;
        }
        store.advertisedScopedCatalogBySessionId.set(sessionId, {
            configFingerprint: fingerprint,
            servers: new Map(),
            toolsByServer: new Map(),
            signaturesByServer: new Map(),
        });
    };
    return {
        store,
        forgetSessionKeysForSessionId,
        runtimeKeysForSessionId,
        totalActiveLeasesForSessionId,
        runExclusiveOnRuntimeKey,
        sweepIdleRuntimes,
        enforceRequesterRuntimeCap,
        ensureIdleSweepTimer,
        clearIdleSweepTimer,
        disposeRuntimeKeyNow,
        disposeRuntimeKeys,
        disposeManagedSession,
        rememberAdvertisedScopedCatalog,
        getAdvertisedScopedCatalog,
        reconcileAdvertisedScopedCatalogConfig,
    };
}
