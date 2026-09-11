import { loadBundledPluginPublicSurfaceModuleSyncCore } from "./facade-loader.js";
function loadBrowserControlAuthSurface() {
    // Browser owns auth generation and env precedence; this SDK wrapper only keeps
    // the lazy public facade stable for plugin authors.
    return loadBundledPluginPublicSurfaceModuleSyncCore({
        dirName: "browser",
        artifactBasename: "browser-control-auth.js",
    });
}
/** Resolves browser control auth from config/env without generating new credentials. */
export function resolveBrowserControlAuth(cfg, env = process.env) {
    return loadBrowserControlAuthSurface().resolveBrowserControlAuth(cfg, env);
}
/** Returns whether browser control auth should be generated for this environment. */
export function shouldAutoGenerateBrowserAuth(env) {
    return loadBrowserControlAuthSurface().shouldAutoGenerateBrowserAuth(env);
}
/** Ensures browser control auth exists, returning any token generated during the call. */
export async function ensureBrowserControlAuth(params) {
    return await loadBrowserControlAuthSurface().ensureBrowserControlAuth(params);
}
