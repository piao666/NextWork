import { pruneMapToMaxSize } from "../infra/map-size.js";
import { registerPluginMetadataProcessMemoLifecycleClear } from "./plugin-metadata-lifecycle.js";
/** Small process-local LRU cache for runtime registries and compiled validators. */
export class PluginLruCache {
    #maxEntries;
    #entries = new Map();
    constructor(maxEntries) {
        this.#maxEntries = normalizeMaxEntries(maxEntries, 1);
    }
    get size() {
        return this.#entries.size;
    }
    clear() {
        this.#entries.clear();
    }
    deleteValue(value) {
        for (const [key, entry] of this.#entries) {
            if (entry === value) {
                this.#entries.delete(key);
            }
        }
    }
    /** Returns a cached value and refreshes its recency when present. */
    get(cacheKey) {
        const cached = this.getResult(cacheKey);
        return cached.hit ? cached.value : undefined;
    }
    /** Returns a hit/miss result and promotes hits to the newest LRU position. */
    getResult(cacheKey) {
        if (!this.#entries.has(cacheKey)) {
            return { hit: false };
        }
        const cached = this.#entries.get(cacheKey);
        this.#entries.delete(cacheKey);
        this.#entries.set(cacheKey, cached);
        return { hit: true, value: cached };
    }
    /** Stores a value as the newest entry and evicts oldest entries past capacity. */
    set(cacheKey, value) {
        if (this.#entries.has(cacheKey)) {
            this.#entries.delete(cacheKey);
        }
        this.#entries.set(cacheKey, value);
        pruneMapToMaxSize(this.#entries, this.#maxEntries);
    }
}
/** Resolves a config-scoped cached value; calls without config intentionally bypass caching. */
export function resolveConfigScopedRuntimeCacheValue(params) {
    if (!params.config) {
        return params.load();
    }
    let configCache = params.cache.get(params.config);
    if (!configCache) {
        configCache = new Map();
        params.cache.set(params.config, configCache);
    }
    if (configCache.has(params.key)) {
        return configCache.get(params.key);
    }
    const loaded = params.load();
    configCache.set(params.key, loaded);
    return loaded;
}
/** Encodes structured cache dimensions without separator ambiguity. */
export function createPluginCacheKey(parts) {
    return JSON.stringify(parts);
}
/** Creates a config-scoped promise cache that drops rejected loads so callers can retry. */
export function createConfigScopedPromiseLoader(load) {
    let defaultPromise;
    let promisesByConfig = new WeakMap();
    const createPromise = (config) => {
        const promise = Promise.resolve().then(() => load(config));
        void promise.catch(() => {
            if (config) {
                if (promisesByConfig.get(config) === promise) {
                    promisesByConfig.delete(config);
                }
            }
            else if (defaultPromise === promise) {
                defaultPromise = undefined;
            }
        });
        return promise;
    };
    const loader = {
        async load(config) {
            if (!config) {
                defaultPromise ??= createPromise();
                return await defaultPromise;
            }
            const cached = promisesByConfig.get(config);
            if (cached) {
                return await cached;
            }
            const promise = createPromise(config);
            promisesByConfig.set(config, promise);
            return await promise;
        },
        clear() {
            defaultPromise = undefined;
            promisesByConfig = new WeakMap();
        },
    };
    // Resolved values can retain executable plugin callbacks past install, replacement, or removal.
    registerPluginMetadataProcessMemoLifecycleClear(() => loader.clear());
    return loader;
}
function normalizeMaxEntries(value, fallback) {
    if (!Number.isFinite(value) || value <= 0) {
        return fallback;
    }
    return Math.max(1, Math.floor(value));
}
