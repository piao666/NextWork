/** Cache state helper for plugin loader registries, in-flight loads, and warning suppression. */
import { PluginLruCache } from "./plugin-cache-primitives.js";
/** Error thrown when one plugin registry cache key attempts nested loading. */
class PluginLoadReentryError extends Error {
    cacheKey;
    constructor(cacheKey) {
        super(`plugin load reentry detected for cache key: ${cacheKey}`);
        this.name = "PluginLoadReentryError";
        this.cacheKey = cacheKey;
    }
}
/** Small registry cache with reentry detection and per-key warning memory. */
export class PluginLoaderCacheState {
    #registryCache;
    #inFlightLoads = new Set();
    #openAllowlistWarningCache;
    constructor(defaultMaxEntries) {
        this.#registryCache = new PluginLruCache(defaultMaxEntries);
        this.#openAllowlistWarningCache = new PluginLruCache(defaultMaxEntries);
    }
    clear() {
        this.#registryCache.clear();
        this.#inFlightLoads.clear();
        this.#openAllowlistWarningCache.clear();
    }
    clearCachedRegistries() {
        this.#registryCache.clear();
        this.#openAllowlistWarningCache.clear();
    }
    get(cacheKey) {
        return this.#registryCache.get(cacheKey);
    }
    set(cacheKey, state) {
        this.#registryCache.set(cacheKey, state);
    }
    deleteValue(state) {
        this.#registryCache.deleteValue(state);
    }
    isLoadInFlight(cacheKey) {
        return this.#inFlightLoads.has(cacheKey);
    }
    beginLoad(cacheKey) {
        if (this.#inFlightLoads.has(cacheKey)) {
            throw new PluginLoadReentryError(cacheKey);
        }
        this.#inFlightLoads.add(cacheKey);
    }
    finishLoad(cacheKey) {
        this.#inFlightLoads.delete(cacheKey);
    }
    hasOpenAllowlistWarning(cacheKey) {
        return this.#openAllowlistWarningCache.get(cacheKey) === true;
    }
    recordOpenAllowlistWarning(cacheKey) {
        this.#openAllowlistWarningCache.set(cacheKey, true);
    }
}
