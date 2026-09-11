// Provides small process-local dedupe caches.
import { resolveNonNegativeIntegerOption } from "../../packages/normalization-core/src/number-coercion.js";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
import { pruneMapToMaxSize } from "./map-size.js";
/** @deprecated Use resolveNonNegativeIntegerOption for new internal numeric option normalization. */
export { resolveNonNegativeIntegerOption as resolveDedupeNonNegativeInteger };
/** Creates a bounded in-memory dedupe cache with optional TTL expiry. */
export function createDedupeCache(options) {
    const ttlMs = resolveNonNegativeIntegerOption(options.ttlMs, 0);
    const maxSize = resolveNonNegativeIntegerOption(options.maxSize, 0);
    const cache = new Map();
    const record = (key, recordedAt, ownerToken) => {
        cache.delete(key);
        cache.set(key, { recordedAt, ...(ownerToken ? { ownerToken } : {}) });
    };
    const touch = (key, now) => {
        record(key, now, cache.get(key)?.ownerToken);
    };
    const prune = (now) => {
        const cutoff = ttlMs > 0 ? now - ttlMs : undefined;
        if (cutoff !== undefined) {
            for (const [entryKey, entry] of cache) {
                if (entry.recordedAt <= cutoff) {
                    cache.delete(entryKey);
                }
            }
        }
        if (maxSize <= 0) {
            cache.clear();
            return;
        }
        pruneMapToMaxSize(cache, maxSize);
    };
    const hasUnexpired = (key, now, touchOnRead) => {
        const existing = cache.get(key);
        if (!existing) {
            return false;
        }
        if (ttlMs > 0 && now - existing.recordedAt >= ttlMs) {
            cache.delete(key);
            return false;
        }
        if (touchOnRead) {
            // check() refreshes recency so active duplicate bursts keep their key near the LRU tail.
            touch(key, now);
        }
        return true;
    };
    return {
        check: (key, now, ownerToken) => {
            if (!key) {
                return false;
            }
            const checkedAt = now ?? Date.now();
            if (hasUnexpired(key, checkedAt, true)) {
                return true;
            }
            record(key, checkedAt, ownerToken);
            prune(checkedAt);
            return false;
        },
        peek: (key, now = Date.now()) => {
            if (!key) {
                return false;
            }
            return hasUnexpired(key, now, false);
        },
        delete: (key, ownerToken) => {
            if (!key) {
                return;
            }
            if (ownerToken && cache.get(key)?.ownerToken !== ownerToken) {
                return;
            }
            cache.delete(key);
        },
        clear: () => {
            cache.clear();
        },
        size: () => cache.size,
    };
}
/** Resolves a process-global dedupe cache for hot paths that can load this module twice. */
export function resolveGlobalDedupeCache(key, options) {
    return resolveGlobalSingleton(key, () => createDedupeCache(options));
}
