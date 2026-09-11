export function createPendingApprovalRegistry() {
    const pending = new Map();
    const remove = (id, expected) => {
        const entry = pending.get(id);
        if (!entry || (expected && entry !== expected)) {
            return undefined;
        }
        pending.delete(id);
        clearTimeout(entry.timeoutId);
        return entry;
    };
    const isCurrent = (entry) => pending.get(entry.id) === entry;
    const begin = (id, value) => {
        remove(id);
        const entry = { id, value, delivering: true };
        pending.set(id, entry);
        return entry;
    };
    const completeDelivery = async (entry, value) => {
        if (!isCurrent(entry)) {
            return;
        }
        entry.value = value;
        entry.delivering = false;
        if (entry.queued) {
            remove(entry.id, entry);
            await entry.queued(entry);
        }
    };
    const settle = (id, terminal) => {
        const entry = pending.get(id);
        if (!entry) {
            return { status: "missing" };
        }
        if (entry.delivering) {
            // First terminal event wins, but its notice waits until pending delivery finishes.
            entry.queued ??= terminal;
            return { status: "queued" };
        }
        remove(id, entry);
        return { status: "taken", entry, terminal };
    };
    const scheduleExpiry = (entry, timeoutMs, onExpire) => {
        if (!isCurrent(entry)) {
            return;
        }
        entry.timeoutId = setTimeout(() => {
            const expired = settle(entry.id, onExpire);
            if (expired.status === "taken") {
                void expired.terminal(expired.entry);
            }
        }, timeoutMs);
        entry.timeoutId.unref?.();
    };
    const clear = () => {
        for (const entry of pending.values()) {
            clearTimeout(entry.timeoutId);
        }
        pending.clear();
    };
    const has = (id) => pending.has(id);
    return { has, begin, isCurrent, completeDelivery, settle, scheduleExpiry, remove, clear };
}
