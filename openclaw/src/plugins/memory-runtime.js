// Runtime bridge for plugin-owned memory hooks and state.
import { resolveAgentWorkspaceDir } from "../agents/agent-scope.js";
import { resolveUserPath } from "../utils.js";
import { normalizePluginsConfig } from "./config-state.js";
import { loadPluginRegistryHandle, resolvePluginRegistryLoadCacheKey } from "./loader.js";
import { getMemoryRuntime, resolveMemoryCapabilityRegistration, setStandaloneMemoryManagerActive, } from "./memory-state.js";
import { withPluginRuntimeRegistryScope } from "./runtime/gateway-request-scope.js";
let standaloneMemoryRegistrySlot;
const registeredMemoryManagerAdapters = new WeakMap();
function normalizeRegisteredMemoryReadResult(result) {
    if (result.status === "ok" || result.status === "not_found") {
        return result;
    }
    return { ...result, status: "ok" };
}
function normalizeRegisteredMemoryManager(manager) {
    const existing = registeredMemoryManagerAdapters.get(manager);
    if (existing) {
        return existing;
    }
    const readFile = async (params) => normalizeRegisteredMemoryReadResult(await manager.readFile(params));
    const adapter = new Proxy(manager, {
        get(target, property) {
            if (property === "readFile") {
                return readFile;
            }
            const value = Reflect.get(target, property, target);
            if (typeof value !== "function") {
                return value;
            }
            // Registered managers may use class/private state, so calls retain the target receiver.
            return value.bind(target);
        },
        // SAFETY: readFile is replaced with the canonical adapter; every other member is unchanged.
    });
    registeredMemoryManagerAdapters.set(manager, adapter);
    return adapter;
}
/** Resolves the configured memory slot to the single runtime plugin that may load memory. */
function resolveMemoryRuntimePluginIds(config) {
    const plugins = normalizePluginsConfig(config.plugins);
    const memorySlot = plugins.slots.memory;
    if (!plugins.enabled || typeof memorySlot !== "string" || memorySlot.trim().length === 0) {
        return [];
    }
    const pluginId = memorySlot.trim();
    if (plugins.deny.includes(pluginId) || plugins.entries[pluginId]?.enabled === false) {
        return [];
    }
    return [pluginId];
}
function resolveMemoryRuntimeWorkspaceDir(cfg, agentId) {
    const dir = resolveAgentWorkspaceDir(cfg, agentId);
    if (typeof dir !== "string" || !dir.trim()) {
        return undefined;
    }
    return resolveUserPath(dir);
}
function resolveMemoryRuntimeFromRegistry(registry) {
    return resolveMemoryCapabilityRegistration(registry.memoryCapabilities)?.capability.runtime;
}
function listCurrentMemoryRuntimeOwners() {
    const current = getMemoryRuntime();
    const owners = new Map();
    for (const [runtime, registry] of standaloneMemoryRegistrySlot?.retiredRuntimes ?? []) {
        owners.set(runtime, { runtime, registry });
    }
    if (current) {
        owners.set(current, { runtime: current });
    }
    if (standaloneMemoryRegistrySlot) {
        const runtime = resolveMemoryRuntimeFromRegistry(standaloneMemoryRegistrySlot.registry);
        if (runtime) {
            owners.set(runtime, { runtime, registry: standaloneMemoryRegistrySlot.registry });
        }
    }
    return [...owners.values()];
}
function withMemoryRuntimeOwner(owner, run) {
    return withPluginRuntimeRegistryScope(owner.registry, () => run(owner.runtime));
}
function ensureMemoryRuntime(params) {
    const current = getMemoryRuntime();
    if (current || !params) {
        return current ? { runtime: current } : undefined;
    }
    const onlyPluginIds = resolveMemoryRuntimePluginIds(params.cfg);
    if (onlyPluginIds.length === 0) {
        return undefined;
    }
    const workspaceDir = resolveMemoryRuntimeWorkspaceDir(params.cfg, params.agentId);
    const loadOptions = {
        config: params.cfg,
        onlyPluginIds,
        workspaceDir,
        activate: false,
    };
    const key = resolvePluginRegistryLoadCacheKey(loadOptions);
    if (standaloneMemoryRegistrySlot?.key === key) {
        const runtime = resolveMemoryRuntimeFromRegistry(standaloneMemoryRegistrySlot.registry);
        return runtime ? { runtime, registry: standaloneMemoryRegistrySlot.registry } : undefined;
    }
    const registry = loadPluginRegistryHandle(loadOptions);
    if (!registry) {
        return undefined;
    }
    const runtime = resolveMemoryRuntimeFromRegistry(registry);
    const previousSlot = standaloneMemoryRegistrySlot;
    const retiredRuntimes = new Map(previousSlot?.retiredRuntimes);
    const previousRuntime = previousSlot
        ? resolveMemoryRuntimeFromRegistry(previousSlot.registry)
        : undefined;
    if (previousSlot && previousRuntime && previousRuntime !== runtime) {
        retiredRuntimes.set(previousRuntime, previousSlot.registry);
    }
    standaloneMemoryRegistrySlot = { key, registry, retiredRuntimes };
    return runtime ? { runtime, registry } : undefined;
}
/** Returns the active plugin-backed memory search manager for an agent. */
export async function getActiveMemorySearchManagerCore(params) {
    const owner = ensureMemoryRuntime(params);
    if (!owner) {
        return { manager: null, error: "memory plugin unavailable" };
    }
    if (owner.registry) {
        setStandaloneMemoryManagerActive(true);
    }
    const result = await withMemoryRuntimeOwner(owner, async (runtime) => await runtime.getMemorySearchManager(params));
    return {
        ...result,
        manager: result.manager ? normalizeRegisteredMemoryManager(result.manager) : null,
    };
}
/** Applies the selected memory plugin's authorization policy to raw search hits. */
export async function authorizeActiveMemorySearchHits(params) {
    const owner = ensureMemoryRuntime(params);
    if (!owner) {
        // Session artifacts need plugin-owned identity mapping before they are safe
        // to expose. Runtimes without that capability may still return memory hits.
        return params.hits.filter((hit) => hit.source !== "sessions");
    }
    return await withMemoryRuntimeOwner(owner, async (runtime) => {
        if (!runtime.authorizeSearchHits) {
            return params.hits.filter((hit) => hit.source !== "sessions");
        }
        return await runtime.authorizeSearchHits(params);
    });
}
/** Classifies workspace memory paths through the selected memory plugin's provenance owner. */
export async function classifyActiveMemoryWorkspacePaths(params) {
    const owner = ensureMemoryRuntime(params);
    if (!owner) {
        return { status: "unavailable" };
    }
    if (!owner.runtime.classifyWorkspaceMemoryPaths) {
        return { status: "unsupported" };
    }
    const classifications = await withMemoryRuntimeOwner(owner, async (runtime) => await runtime.classifyWorkspaceMemoryPaths(params));
    return { status: "classified", classifications };
}
/** Resolves current memory backend config without constructing a manager. */
export function resolveActiveMemoryBackendConfig(params) {
    const owner = ensureMemoryRuntime(params);
    return owner
        ? withMemoryRuntimeOwner(owner, (runtime) => runtime.resolveMemoryBackendConfig(params))
        : null;
}
/** Closes all active plugin-backed memory search managers. */
export async function closeActiveMemorySearchManagersCore(cfg) {
    void cfg;
    await Promise.all(listCurrentMemoryRuntimeOwners().map((owner) => withMemoryRuntimeOwner(owner, async (runtime) => {
        await runtime.closeAllMemorySearchManagers?.();
    })));
    standaloneMemoryRegistrySlot?.retiredRuntimes.clear();
    setStandaloneMemoryManagerActive(false);
}
/** Closes the plugin-backed memory search manager for one agent. */
export async function closeActiveMemorySearchManagerCore(params) {
    await Promise.all(listCurrentMemoryRuntimeOwners().map((owner) => withMemoryRuntimeOwner(owner, async (runtime) => {
        await runtime.closeMemorySearchManager?.(params);
    })));
}
function resetStandaloneMemoryRegistrySlot() {
    standaloneMemoryRegistrySlot = undefined;
    setStandaloneMemoryManagerActive(false);
}
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.memoryRuntimeTestApi")] = {
        resetStandaloneMemoryRegistrySlot,
    };
}
