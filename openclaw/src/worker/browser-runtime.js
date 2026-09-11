/** Core-private adapter for the bundled Browser plugin's attached worker runtime. */
import { execFile } from "node:child_process";
import { loadBundledPluginPublicSurfaceModuleSyncCore } from "../plugin-sdk/facade-loader.js";
const WORKER_BROWSER_LAUNCH_TIMEOUT_MS = 30000;
const WORKER_BROWSER_LAUNCH_OUTPUT_LIMIT_BYTES = 64 * 1024;
function runWorkerBrowserLauncher(launcherPath) {
    return new Promise((resolve, reject) => {
        execFile(launcherPath, [], {
            timeout: WORKER_BROWSER_LAUNCH_TIMEOUT_MS,
            maxBuffer: WORKER_BROWSER_LAUNCH_OUTPUT_LIMIT_BYTES,
            windowsHide: true,
        }, (error) => {
            if (error) {
                reject(new Error(`Worker Browser launcher failed: ${error.message}`, {
                    cause: error,
                }));
                return;
            }
            resolve();
        });
    });
}
/** Materialize the exact bundled Browser runtime; no descriptor-controlled plugin path is used. */
export async function createWorkerBrowserToolRuntime(params) {
    const browserRuntime = params.runtime ??
        loadBundledPluginPublicSurfaceModuleSyncCore({
            dirName: "browser",
            artifactBasename: "runtime-api.js",
            trackedPluginId: "browser",
        });
    return await browserRuntime.createAttachedBrowserToolRuntime({
        cdpUrl: params.descriptor.cdpUrl,
        ensureAttachTarget: async () => await runWorkerBrowserLauncher(params.descriptor.launcherPath),
        agentSessionKey: params.sessionKey,
        agentDir: params.stateDir,
        workspaceDir: params.workspaceDir,
    });
}
