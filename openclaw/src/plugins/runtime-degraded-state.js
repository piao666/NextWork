import { resolveRealpathOrAbsolute } from "../infra/boundary-path.js";
let activeDegradedPlugins = [];
function cloneDegradedPlugin(plugin) {
    return {
        ...plugin,
        diagnostic: { ...plugin.diagnostic },
    };
}
/** Converts verified ownership failures into the quarantine state used for this boot. */
export function buildDegradedPluginsFromVerificationFailures(failures) {
    const degraded = new Map();
    for (const failure of failures) {
        // One owner produces one quarantine record even when several payload files
        // fail verification; startup already emits every finding before this fold.
        if (degraded.has(failure.pluginId)) {
            continue;
        }
        degraded.set(failure.pluginId, {
            pluginId: failure.pluginId,
            state: "configured-unavailable",
            diagnostic: {
                kind: "plugin-verification",
                reason: failure.reason,
                detail: failure.detail,
                ...(failure.installPath ? { installPath: failure.installPath } : {}),
            },
        });
    }
    return [...degraded.values()];
}
/** Replaces the process-local quarantine snapshot established before Gateway plugin loading. */
export function setActiveDegradedPlugins(plugins) {
    activeDegradedPlugins = plugins.map(cloneDegradedPlugin);
}
export function listActiveDegradedPlugins() {
    return activeDegradedPlugins.map(cloneDegradedPlugin);
}
export function findActiveDegradedPlugin(pluginId) {
    const plugin = activeDegradedPlugins.find((entry) => entry.pluginId === pluginId);
    return plugin ? cloneDegradedPlugin(plugin) : undefined;
}
/** Drops a verification failure that belongs to a different selected plugin root. */
export function clearActiveDegradedPlugin(pluginId) {
    activeDegradedPlugins = activeDegradedPlugins.filter((entry) => entry.pluginId !== pluginId);
}
/** Matches an install-record path and discovered root across symlink/path aliases. */
export function pluginInstallPathMatchesRoot(installPath, rootDir) {
    if (!installPath) {
        return false;
    }
    return resolveRealpathOrAbsolute(installPath) === resolveRealpathOrAbsolute(rootDir);
}
/** Matches install-record and discovered roots across symlink/path aliases. */
export function degradedPluginMatchesRoot(plugin, rootDir) {
    return pluginInstallPathMatchesRoot(plugin.diagnostic.installPath, rootDir);
}
/** Removes the known private install root before diagnostics leave the Gateway process. */
export function toPublicPluginVerificationDiagnostic(diagnostic) {
    const detail = diagnostic.reason === "missing-openclaw-peer-link"
        ? 'Plugin declares peerDependency "openclaw", but its host peer link is missing or invalid.'
        : diagnostic.installPath
            ? diagnostic.detail.replaceAll(diagnostic.installPath, "<plugin-install>")
            : diagnostic.detail;
    return {
        kind: diagnostic.kind,
        reason: diagnostic.reason,
        detail,
    };
}
export function formatPluginVerificationDiagnostic(diagnostic) {
    const publicDiagnostic = toPublicPluginVerificationDiagnostic(diagnostic);
    return `configured plugin payload verification failed (${publicDiagnostic.reason}): ${publicDiagnostic.detail}`;
}
