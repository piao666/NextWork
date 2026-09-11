// Resolves plugin root directories for bundled and installed plugins.
import path from "node:path";
import { normalizeStringEntries } from "@openclaw/normalization-core/string-normalization";
import { resolveUserPath } from "../utils.js";
import { resolveBundledPluginsDir } from "./bundled-dir.js";
import { resolveOpenClawDevSourceRoot } from "./dev-source-root.js";
import { resolveDefaultPluginExtensionsDir } from "./install-paths.js";
export function resolvePluginSourceRoots(params) {
    const env = params.env ?? process.env;
    const workspaceRoot = params.workspaceDir ? resolveUserPath(params.workspaceDir, env) : undefined;
    const stock = resolveBundledPluginsDir(env);
    const global = resolveDefaultPluginExtensionsDir(env);
    const workspace = workspaceRoot ? path.join(workspaceRoot, ".openclaw", "extensions") : undefined;
    return { stock, global, workspace };
}
// Shared env-aware key inputs for plugin loader registry reuse.
export function resolvePluginCacheInputs(params) {
    const env = params.env ?? process.env;
    const roots = resolvePluginSourceRoots({
        workspaceDir: params.workspaceDir,
        env,
    });
    // Preserve caller order because load-path precedence follows input order.
    const loadPaths = normalizeStringEntries((params.loadPaths ?? []).filter((entry) => typeof entry === "string")).map((entry) => resolveUserPath(entry, env));
    return { roots, loadPaths, devSourceRoot: resolveOpenClawDevSourceRoot(env) };
}
