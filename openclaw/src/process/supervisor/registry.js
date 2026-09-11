/** In-memory run index for the supervisor; callers receive detached snapshots. */
function nowMs() {
    return Date.now();
}
const DEFAULT_MAX_EXITED_RECORDS = 2000;
function resolveMaxExitedRecords(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
        return DEFAULT_MAX_EXITED_RECORDS;
    }
    return Math.max(1, Math.floor(value));
}
/**
 * Create the supervisor's mutable run registry. Exited records are retained
 * only for diagnostics, so the cap bounds memory without touching live runs.
 */
export function createRunRegistry(options) {
    const records = new Map();
    const maxExitedRecords = resolveMaxExitedRecords(options?.maxExitedRecords);
    // Keep this exact across every write path so ordinary finalization never scans all records.
    let exitedRecords = 0;
    const pruneExitedRecords = () => {
        if (exitedRecords <= maxExitedRecords) {
            return;
        }
        // Map insertion order is the retention policy: oldest exited records leave first.
        for (const [runId, record] of records.entries()) {
            if (exitedRecords <= maxExitedRecords) {
                break;
            }
            if (record.state !== "exited") {
                continue;
            }
            records.delete(runId);
            exitedRecords -= 1;
        }
    };
    const add = (record) => {
        if (records.get(record.runId)?.state === "exited") {
            exitedRecords -= 1;
        }
        records.set(record.runId, { ...record });
        if (record.state === "exited") {
            exitedRecords += 1;
        }
    };
    const get = (runId) => {
        const record = records.get(runId);
        return record ? { ...record } : undefined;
    };
    const updateState = (runId, state, patch) => {
        const current = records.get(runId);
        if (!current) {
            return undefined;
        }
        if (current.state !== "exited" && state === "exited") {
            exitedRecords += 1;
        }
        else if (current.state === "exited" && state !== "exited") {
            exitedRecords -= 1;
        }
        const updatedAtMs = nowMs();
        const next = {
            ...current,
            ...patch,
            state,
            updatedAtMs,
            lastOutputAtMs: current.lastOutputAtMs,
        };
        records.set(runId, next);
        return { ...next };
    };
    const touchOutput = (runId) => {
        const current = records.get(runId);
        if (!current) {
            return;
        }
        const ts = nowMs();
        records.set(runId, {
            ...current,
            lastOutputAtMs: ts,
            updatedAtMs: ts,
        });
    };
    const finalize = (runId, exit) => {
        const current = records.get(runId);
        if (!current || current.state === "exited") {
            return;
        }
        const ts = nowMs();
        const next = {
            ...current,
            state: "exited",
            // First terminal observation wins; late fallback timers must not rewrite
            // the exit reason or signal after a real process exit has been recorded.
            terminationReason: current.terminationReason ?? exit.reason,
            exitCode: exit.exitCode,
            exitSignal: exit.exitSignal,
            updatedAtMs: ts,
        };
        records.set(runId, next);
        exitedRecords += 1;
        pruneExitedRecords();
    };
    return {
        add,
        get,
        updateState,
        touchOutput,
        finalize,
    };
}
