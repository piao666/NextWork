import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
import { createPluginCacheArtifacts, createPluginRootArtifacts, } from "./plugin-cache-artifacts.js";
import { createPluginCacheManagement, } from "./plugin-cache-management.js";
import { createPluginCacheMetadata } from "./plugin-cache-metadata.js";
import { createPluginCacheSdk } from "./plugin-cache-sdk.js";
const state = resolveGlobalSingleton(Symbol.for("openclaw.pluginCache"), () => ({
    scope: new AsyncLocalStorage(),
    snapshotOwners: new WeakMap(),
}));
/** A cache generation owns progressively acquired facts, never mutable activation state. */
export function createPluginCache(options = {}) {
    return {
        kind: options.kind ?? "operation",
        roots: new Map(),
        rootAliases: new Map(),
        sdk: createPluginCacheSdk(),
        ...createPluginCacheMetadata(),
        ...createPluginCacheManagement(),
        ...createPluginCacheArtifacts(),
    };
}
export function getProcessPluginCache() {
    return (state.current ??= createPluginCache({ kind: "process" }));
}
/** Startup publishes its complete owner, including facts acquired before the kernel existed. */
export function adoptProcessPluginCache(cache) {
    cache.kind = "process";
    state.current = cache;
}
export function getScopedPluginCache() {
    return state.scope.getStore();
}
export function getPluginCache() {
    return getScopedPluginCache() ?? getProcessPluginCache();
}
export function withPluginCache(cache, run) {
    return state.scope.run(cache, run);
}
/** Frozen views retain their producer so deferred access fills the same generation. */
export function bindPluginMetadataSnapshotCache(snapshot, cache = getPluginCache()) {
    state.snapshotOwners.set(snapshot, cache);
}
export function getPluginMetadataSnapshotCache(snapshot) {
    return state.snapshotOwners.get(snapshot) ?? getPluginCache();
}
/** Only the lifecycle owner retires the process cache; operation scopes remain independent. */
export function resetPluginCache() {
    const previous = state.current;
    state.current = undefined;
    previous?.disposeModules?.();
}
export function getPluginCacheRoot(rootDir) {
    const cache = getPluginCache();
    const lexical = path.resolve(rootDir);
    const key = cache.rootAliases.get(lexical) ?? lexical;
    let root = cache.roots.get(key);
    if (!root) {
        root = {
            rootDir: key,
            files: new Map(),
            checkedEntries: new Map(),
            paths: new Map(),
            ...createPluginRootArtifacts(),
        };
        cache.roots.set(key, root);
    }
    return root;
}
function mergeRootFacts(target, source) {
    for (const [key, value] of source) {
        if (!target.has(key)) {
            target.set(key, value);
        }
    }
}
/** Bind aliases only after a checked file establishes their shared package boundary. */
export function bindPluginCacheRoot(rootDir, canonicalRoot) {
    const cache = getPluginCache();
    const lexical = path.resolve(rootDir);
    const canonical = path.resolve(canonicalRoot);
    const root = getPluginCacheRoot(lexical);
    root.rootDir = canonical;
    const existing = cache.roots.get(canonical);
    if (existing && existing !== root) {
        // Preserve the first checked facts while sharing maps with retained root references.
        mergeRootFacts(root.files, existing.files);
        mergeRootFacts(root.checkedEntries, existing.checkedEntries);
        mergeRootFacts(root.paths, existing.paths);
        mergeRootFacts(root.artifacts, existing.artifacts);
        mergeRootFacts(root.runtimeArtifacts, existing.runtimeArtifacts);
        mergeRootFacts(root.entryBoundaries, existing.entryBoundaries);
        mergeRootFacts(root.entryPaths, existing.entryPaths);
        root.directory ??= existing.directory;
        root.publicSurfaceBoundary ??= existing.publicSurfaceBoundary;
        for (const artifact of existing.artifactLoadsInProgress) {
            root.artifactLoadsInProgress.add(artifact);
        }
        Object.assign(existing, root);
    }
    cache.roots.set(canonical, root);
    cache.rootAliases.set(lexical, canonical);
    return root;
}
export function getPluginCacheSource(modulePath, cache = getPluginCache()) {
    const lexical = path.resolve(modulePath.startsWith("file:") ? fileURLToPath(modulePath) : modulePath);
    const key = cache.sourceAliases.get(lexical) ?? lexical;
    let source = cache.sources.get(key);
    if (!source) {
        source = { variants: new Map(), validatedBoundaries: new Set() };
        cache.sources.set(key, source);
    }
    return source;
}
