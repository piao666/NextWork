/**
 * Public SDK facade for browser cleanup and trash operations.
 */
import { canLoadActivatedBundledPluginPublicSurface, tryLoadActivatedBundledPluginPublicSurfaceModuleSync, } from "./facade-runtime.js";
export { movePathToTrash } from "./browser-trash.js";
function hasRequestedSessionKeys(sessionKeys) {
    return sessionKeys.some((key) => Boolean(key?.trim()));
}
function loadBrowserMaintenanceSurface() {
    const request = {
        dirName: "browser",
        artifactBasename: "browser-maintenance.js",
    };
    if (!canLoadActivatedBundledPluginPublicSurface(request)) {
        return null;
    }
    return tryLoadActivatedBundledPluginPublicSurfaceModuleSync(request);
}
/** Closes tracked browser tabs for requested session keys when the browser plugin is active. */
export async function closeTrackedBrowserTabsForSessions(params) {
    if (!hasRequestedSessionKeys(params.sessionKeys)) {
        return 0;
    }
    let surface;
    try {
        surface = loadBrowserMaintenanceSurface();
    }
    catch (error) {
        params.onWarn?.(`browser cleanup unavailable: ${String(error)}`);
        return 0;
    }
    if (!surface) {
        return 0;
    }
    return await surface.closeTrackedBrowserTabsForSessions(params);
}
