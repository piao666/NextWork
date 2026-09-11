import { loadActivatedBundledPluginPublicSurfaceModuleSync } from "./facade-runtime.js";
function loadFacadeModule() {
    return loadActivatedBundledPluginPublicSurfaceModuleSync({
        dirName: "browser",
        artifactBasename: "runtime-api.js",
    });
}
/** Starts the browser bridge runtime from the activated browser plugin facade. */
export async function startBrowserBridgeServer(params) {
    return await loadFacadeModule().startBrowserBridgeServer(params);
}
/** Stops a browser bridge server previously returned by startBrowserBridgeServer. */
export async function stopBrowserBridgeServer(server) {
    await loadFacadeModule().stopBrowserBridgeServer(server);
}
