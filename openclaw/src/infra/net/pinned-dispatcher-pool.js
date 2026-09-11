import { closeDispatcher } from "./ssrf.js";
/**
 * Bounded cache of reusable DNS-pinned dispatchers.
 *
 * Callers must perform fresh DNS and SSRF validation before every acquisition
 * and include the resulting origin, address set, and connection policy in the key.
 */
export class PinnedDispatcherPool {
    entries = new Map();
    ownedEntries = new Set();
    maxEntries;
    idleTtlMs;
    closed = false;
    constructor(options) {
        this.maxEntries = options.maxEntries;
        this.idleTtlMs = options.idleTtlMs;
    }
    acquire(params) {
        if (this.closed) {
            return undefined;
        }
        const existing = this.entries.get(params.key);
        if (existing) {
            if (existing.idleTimer) {
                clearTimeout(existing.idleTimer);
                existing.idleTimer = undefined;
            }
            existing.activeLeases += 1;
            // Map insertion order is the cache's LRU order.
            this.entries.delete(existing.key);
            this.entries.set(existing.key, existing);
            return this.createLease(existing, true);
        }
        // A changed pin, timeout, or policy for one origin must fence the old
        // dispatcher before a replacement becomes reusable.
        for (const entry of this.entries.values()) {
            if (entry.groupKey === params.groupKey) {
                this.retireEntry(entry);
            }
        }
        if (this.entries.size >= this.maxEntries) {
            const idleEntry = [...this.entries.values()].find((entry) => entry.activeLeases === 0);
            if (idleEntry) {
                this.retireEntry(idleEntry);
            }
        }
        if (this.entries.size >= this.maxEntries) {
            // Never evict a live stream merely to satisfy the reusable-cache cap.
            return undefined;
        }
        const entry = {
            key: params.key,
            groupKey: params.groupKey,
            dispatcher: params.createDispatcher(),
            activeLeases: 1,
        };
        this.ownedEntries.add(entry);
        this.entries.set(entry.key, entry);
        return this.createLease(entry, false);
    }
    async closeAll() {
        this.closed = true;
        const entries = [...this.ownedEntries];
        this.entries.clear();
        await Promise.all(entries.map((entry) => {
            if (entry.idleTimer) {
                clearTimeout(entry.idleTimer);
                entry.idleTimer = undefined;
            }
            // Explicit lifecycle shutdown is bounded by closeDispatcher and must not
            // wait indefinitely for an abandoned response-body finalizer.
            return this.startClose(entry);
        }));
    }
    createLease(entry, reused) {
        let released = false;
        return {
            dispatcher: entry.dispatcher,
            reused,
            release: async () => {
                if (released) {
                    return;
                }
                released = true;
                entry.activeLeases -= 1;
                if (entry.activeLeases > 0) {
                    return;
                }
                if (this.closed || this.entries.get(entry.key) !== entry) {
                    await this.startClose(entry);
                    return;
                }
                entry.idleTimer = setTimeout(() => this.retireEntry(entry), this.idleTtlMs);
                entry.idleTimer.unref?.();
            },
        };
    }
    retireEntry(entry) {
        if (this.entries.get(entry.key) === entry) {
            this.entries.delete(entry.key);
        }
        if (entry.idleTimer) {
            clearTimeout(entry.idleTimer);
            entry.idleTimer = undefined;
        }
        if (entry.activeLeases === 0) {
            void this.startClose(entry);
        }
    }
    startClose(entry) {
        if (entry.closePromise) {
            return entry.closePromise;
        }
        const closePromise = closeDispatcher(entry.dispatcher).finally(() => {
            this.ownedEntries.delete(entry);
        });
        entry.closePromise = closePromise;
        return closePromise;
    }
}
