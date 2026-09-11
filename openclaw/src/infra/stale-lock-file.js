// Determines whether persisted lock-file owners are stale.
import { getFileLockProcessStartTime as defaultGetProcessStartTime, isPidDefinitelyDead as defaultIsPidDefinitelyDead, } from "../shared/pid-alive.js";
function readLockFileOwnerPayload(payload) {
    if (!payload) {
        return null;
    }
    return {
        pid: typeof payload.pid === "number" && Number.isInteger(payload.pid) && payload.pid > 0
            ? payload.pid
            : undefined,
        createdAt: typeof payload.createdAt === "string" ? payload.createdAt : undefined,
        starttime: typeof payload.starttime === "number" &&
            Number.isInteger(payload.starttime) &&
            payload.starttime >= 0
            ? payload.starttime
            : undefined,
    };
}
export function isLockOwnerDefinitelyStale(params) {
    const payload = readLockFileOwnerPayload(params.payload);
    if (payload?.pid) {
        // Timestamp age alone cannot prove the owner stopped writing. Only a
        // mismatched process start time proves PID reuse while the PID is alive.
        if (payload.starttime !== undefined) {
            const currentStarttime = (params.getProcessStartTime ?? defaultGetProcessStartTime)(payload.pid);
            const normalizedStored = process.platform === "darwin" && payload.starttime > 10000000000
                ? Math.floor(payload.starttime / 1000000)
                : payload.starttime;
            if (currentStarttime !== null && currentStarttime !== normalizedStored) {
                return true;
            }
        }
        return (params.isPidDefinitelyDead ?? defaultIsPidDefinitelyDead)(payload.pid);
    }
    // The sidecar is created before its owner payload is written. Without a PID,
    // age cannot distinguish a crashed writer from a suspended live writer.
    return false;
}
export function shouldRemoveDeadOwnerOrExpiredLock(params) {
    const payload = readLockFileOwnerPayload(params.payload);
    if (payload?.pid) {
        return isLockOwnerDefinitelyStale({
            payload: params.payload,
            isPidDefinitelyDead: params.isPidDefinitelyDead,
            getProcessStartTime: params.getProcessStartTime,
        });
    }
    if (!payload?.createdAt) {
        return false;
    }
    const createdAt = Date.parse(payload.createdAt);
    return !Number.isFinite(createdAt) || (params.nowMs ?? Date.now()) - createdAt > params.staleMs;
}
