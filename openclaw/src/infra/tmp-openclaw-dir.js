// Creates temporary OpenClaw directories for runtime scratch work.
import { getWorkerDeploySecureTempRoot } from "../worker/worker-deploy-runtime-registry.js";
/** Preferred shared OpenClaw temp root on POSIX systems when ownership and permissions are safe. */
export const DEFAULT_POSIX_TMP_ROOT = "/tmp/openclaw";
let resolveSecureTempRootRuntime;
function loadResolveSecureTempRoot() {
    if (resolveSecureTempRootRuntime) {
        return resolveSecureTempRootRuntime;
    }
    const injected = getWorkerDeploySecureTempRoot();
    if (injected) {
        resolveSecureTempRootRuntime = injected;
        return injected;
    }
    if (typeof WORKER_DEPLOY_BUILD === "boolean" && WORKER_DEPLOY_BUILD) {
        throw new Error("worker temp-root runtime was not registered before use");
    }
    // Keep this module browser-import safe: fs-safe's temp barrel owns Node-only
    // workspaces, so load it only when the Node runtime actually resolves a temp root.
    const getBuiltinModule = process.getBuiltinModule;
    if (typeof getBuiltinModule !== "function") {
        throw new Error("Node module loading is unavailable for secure temp-root resolution");
    }
    const moduleNamespace = getBuiltinModule("module");
    if (typeof moduleNamespace.createRequire !== "function") {
        throw new Error("Node createRequire is unavailable for secure temp-root resolution");
    }
    const require = moduleNamespace.createRequire(import.meta.url);
    const fsSafeTemp = require("@openclaw/fs-safe/temp");
    resolveSecureTempRootRuntime = fsSafeTemp.resolveSecureTempRoot;
    return resolveSecureTempRootRuntime;
}
/** Resolves a safe OpenClaw temp root, falling back to user-scoped os.tmpdir paths when needed. */
export function resolvePreferredOpenClawTmpDir(options = {}) {
    return loadResolveSecureTempRoot()({
        ...options,
        preferredDir: options.preferredDir ?? DEFAULT_POSIX_TMP_ROOT,
        fallbackPrefix: "openclaw",
        warningPrefix: "[openclaw]",
        unsafeFallbackLabel: "OpenClaw temp dir",
        skipPreferredOnWindows: true,
    });
}
