import { resolveGlobalSingleton } from "../shared/global-singleton.js";
export const MEDIA_CLEANUP_STOP_TIMEOUT_MS = 5000;
const mediaCleanupDrains = resolveGlobalSingleton(Symbol.for("openclaw.gateway.mediaCleanupDrains"), () => new Set());
/** Tracks cleanup work until settlement so later gateway generations retain shared state. */
export function registerMediaCleanupDrain(drain) {
    mediaCleanupDrains.add(drain);
    void drain.finally(() => mediaCleanupDrains.delete(drain));
}
/** Defers a replacement cleanup owner until every prior gateway generation settles. */
export async function waitForMediaCleanupDrainsToSettle() {
    while (mediaCleanupDrains.size > 0) {
        await Promise.allSettled(mediaCleanupDrains);
    }
}
/** Waits for every process-owned cleanup generation, bounded for restart availability. */
export async function waitForMediaCleanupDrains(params) {
    const drains = [...mediaCleanupDrains];
    if (drains.length === 0) {
        return "drained";
    }
    let timeout;
    const timedOut = new Promise((resolve) => {
        timeout = setTimeout(() => resolve(true), params.timeoutMs);
        timeout.unref?.();
    });
    const result = await Promise.race([
        Promise.allSettled(drains).then(() => false),
        timedOut,
    ]);
    if (timeout) {
        clearTimeout(timeout);
    }
    if (result) {
        params.onTimeout?.();
        return "timed-out";
    }
    return "drained";
}
