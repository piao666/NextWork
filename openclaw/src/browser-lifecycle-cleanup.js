import { runBestEffortCleanup } from "./infra/non-fatal-cleanup.js";
import { closeTrackedBrowserTabsForSessions } from "./plugin-sdk/browser-maintenance.js";
function normalizeSessionKeys(sessionKeys) {
    const keys = new Set();
    for (const sessionKey of sessionKeys) {
        const normalized = sessionKey.trim();
        if (normalized) {
            keys.add(normalized);
        }
    }
    return [...keys];
}
function isBrowserCleanupDisabled(cfg) {
    return cfg?.browser?.enabled === false || cfg?.plugins?.entries?.browser?.enabled === false;
}
export async function cleanupBrowserSessionsForLifecycleEnd(params) {
    if (isBrowserCleanupDisabled(params.cfg)) {
        return;
    }
    const sessionKeys = normalizeSessionKeys(params.sessionKeys);
    if (sessionKeys.length === 0) {
        return;
    }
    await runBestEffortCleanup({
        cleanup: async () => {
            await closeTrackedBrowserTabsForSessions({
                sessionKeys,
                onWarn: params.onWarn,
            });
        },
        onError: params.onError,
    });
}
