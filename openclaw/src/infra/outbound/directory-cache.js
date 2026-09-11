// Directory cache stores short-lived projections partitioned by config identity.
import { resolveNonNegativeIntegerOption } from "@openclaw/normalization-core/number-coercion";
import { pruneMapToMaxSize } from "../map-size.js";
/**
 * Serializes channel-directory lookup dimensions into a cache key.
 */
export function buildDirectoryCacheKey(key) {
    const signature = key.signature ?? "default";
    return `${key.channel}:${key.accountId ?? "default"}:${key.kind}:${key.source}:${signature}:query:${key.query ?? ""}`;
}
/**
 * Small TTL cache for channel directory lookups tied to a config object reference.
 */
export class DirectoryCache {
    cachesByConfig = new WeakMap();
    ttlMs;
    maxSize;
    constructor(ttlMs, maxSize = 2000) {
        this.ttlMs = resolveNonNegativeIntegerOption(ttlMs, 0);
        this.maxSize = Math.max(1, resolveNonNegativeIntegerOption(maxSize, 2000));
    }
    /**
     * Returns a cached value after applying config scoping, TTL, and capacity invalidation.
     */
    get(key, cfg) {
        const cache = this.cacheForConfig(cfg);
        this.pruneExpired(cache, Date.now());
        const entry = cache.get(key);
        if (!entry) {
            return undefined;
        }
        return entry.value;
    }
    /**
     * Stores a value and refreshes its recency for bounded-size eviction.
     */
    set(key, value, cfg) {
        const cache = this.cacheForConfig(cfg);
        const now = Date.now();
        this.pruneExpired(cache, now);
        // Refresh insertion order so active keys are less likely to be evicted.
        cache.delete(key);
        cache.set(key, { value, fetchedAt: now });
        pruneMapToMaxSize(cache, this.maxSize);
    }
    /**
     * Clears matching entries without disturbing unrelated cached lookups.
     */
    clearMatching(match, cfg) {
        const cache = this.cachesByConfig.get(cfg);
        if (!cache) {
            return;
        }
        for (const key of cache.keys()) {
            if (match(key)) {
                cache.delete(key);
            }
        }
    }
    /**
     * Drops one config scope or all cached entries.
     */
    clear(cfg) {
        if (cfg) {
            this.cachesByConfig.delete(cfg);
        }
        else {
            this.cachesByConfig = new WeakMap();
        }
    }
    cacheForConfig(cfg) {
        let cache = this.cachesByConfig.get(cfg);
        if (!cache) {
            cache = new Map();
            this.cachesByConfig.set(cfg, cache);
        }
        return cache;
    }
    pruneExpired(cache, now) {
        if (this.ttlMs <= 0) {
            return;
        }
        for (const [cacheKey, entry] of cache) {
            if (now - entry.fetchedAt >= this.ttlMs) {
                cache.delete(cacheKey);
            }
        }
    }
}
