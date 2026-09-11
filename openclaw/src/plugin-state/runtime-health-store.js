// Shared mechanics for cross-process runtime health records persisted in the
// core plugin-state store: envelope validation, process-liveness hygiene, and
// per-process cleanup. Domain modules own record fields and display keys.
import { randomUUID } from "node:crypto";
import { getProcessStartTime } from "../shared/pid-alive.js";
import { createCorePluginStateSyncKeyedStore } from "./plugin-state-store.js";
// One token per process lifetime: a restarted process (even with a recycled
// PID) can never match records written by its predecessor.
const currentProcessToken = randomUUID();
function hasValidEnvelope(value) {
    if (!value || typeof value !== "object") {
        return false;
    }
    const record = value;
    return (typeof record.processId === "number" &&
        Number.isInteger(record.processId) &&
        record.processId > 0 &&
        typeof record.processToken === "string" &&
        record.processToken.length > 0 &&
        (record.processStartTime === null ||
            (typeof record.processStartTime === "number" &&
                Number.isFinite(record.processStartTime) &&
                record.processStartTime >= 0)) &&
        typeof record.failedAtMs === "number" &&
        Number.isFinite(record.failedAtMs));
}
/** Builds the common health envelope for records owned by this process. */
export function createRuntimeHealthRecordEnvelope(failedAt) {
    return {
        processId: process.pid,
        processToken: currentProcessToken,
        processStartTime: getProcessStartTime(process.pid),
        failedAtMs: failedAt.getTime(),
    };
}
// Records surface only with a positive incarnation match; unverifiable
// identity fails closed so a recycled PID can never keep stale failures alive.
// Own PID: the per-process token proves incarnation on every platform.
// Sibling PIDs: the Linux /proc starttime must match; where it is unavailable
// (non-Linux, /proc read failure) sibling visibility is sacrificed instead of
// trusting a bare kill(0) liveness probe.
function processLooksLive(record) {
    if (record.processId === process.pid) {
        return record.processToken === currentProcessToken;
    }
    const currentStartTime = getProcessStartTime(record.processId);
    return currentStartTime !== null && currentStartTime === record.processStartTime;
}
/** Opens a SQLite-backed health record namespace shared across runtime processes. */
export function createRuntimeHealthStore(options) {
    // The keyed store is opened per operation so records follow the state dir
    // active at call time (tests and embedded runtimes swap OPENCLAW_STATE_DIR).
    const openStore = () => createCorePluginStateSyncKeyedStore({
        ownerId: options.ownerId,
        namespace: options.namespace,
        maxEntries: options.maxEntries,
        ...(options.ttlMs != null ? { defaultTtlMs: options.ttlMs } : {}),
    });
    const normalize = (value) => hasValidEnvelope(value) ? options.normalizeRecord(value) : undefined;
    return {
        register(key, record) {
            openStore().register(key, record);
        },
        list() {
            try {
                const byGroup = new Map();
                for (const entry of openStore().entries()) {
                    const record = normalize(entry.value);
                    if (!record || !processLooksLive(record)) {
                        continue;
                    }
                    const groupKey = options.displayKey(record);
                    const existing = byGroup.get(groupKey);
                    const wins = !existing ||
                        (options.pick === "latest"
                            ? record.failedAtMs > existing.failedAtMs
                            : record.failedAtMs < existing.failedAtMs);
                    if (wins) {
                        byGroup.set(groupKey, record);
                    }
                }
                return [...byGroup.values()];
            }
            catch {
                return [];
            }
        },
        clearForProcess(processId, matches) {
            try {
                const store = openStore();
                for (const entry of store.entries()) {
                    const record = normalize(entry.value);
                    if (record?.processId === processId && (!matches || matches(record))) {
                        store.delete(entry.key);
                    }
                }
            }
            catch {
                // Best-effort cleanup; callers also clear their in-memory state.
            }
        },
    };
}
