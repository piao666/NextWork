import { resolveConfigWidePluginManifestRegistry } from "../../../config/io.plugin-metadata.js";
import { withPluginMetadataSnapshotScope, } from "../../../plugins/current-plugin-metadata-snapshot.js";
import { createPluginCache, getPluginMetadataSnapshotCache, withPluginCache, } from "../../../plugins/plugin-cache.js";
import { completePluginMetadataSnapshot, isPluginMetadataSnapshotCompatible, loadPluginMetadataSnapshot, rebasePluginMetadataSnapshotManifestRegistry, } from "../../../plugins/plugin-metadata-snapshot.js";
const configWideDoctorSnapshots = new WeakSet();
/** Aligns Doctor's immutable snapshot view with config-wide agent workspace discovery. */
export function resolveConfigWideDoctorPluginMetadataSnapshot(params) {
    if (configWideDoctorSnapshots.has(params.snapshot)) {
        return params.snapshot;
    }
    const manifestRegistry = resolveConfigWidePluginManifestRegistry({
        config: params.config,
        env: params.env,
        // Doctor calls this after filesystem repairs; the process-current snapshot
        // may describe the pre-repair manifest and must not restore stale owners.
        allowCurrent: false,
    });
    const snapshot = rebasePluginMetadataSnapshotManifestRegistry(params.snapshot, manifestRegistry);
    configWideDoctorSnapshots.add(snapshot);
    return snapshot;
}
/** Promotes validation-scoped metadata to a complete immutable Doctor snapshot. */
export function completeDoctorPluginMetadataSnapshot(params) {
    const snapshot = completePluginMetadataSnapshot(params);
    return snapshot
        ? resolveConfigWideDoctorPluginMetadataSnapshot({
            snapshot,
            config: params.config,
            env: params.env,
        })
        : undefined;
}
/** Reuses one exact immutable plugin metadata generation per Doctor workspace. */
export function createDoctorPluginMetadataSnapshotScope(params) {
    const env = params.env ?? process.env;
    const snapshotsByWorkspace = new Map();
    const readBaseSnapshot = () => params.getBaseSnapshot?.() ?? params.baseSnapshot;
    let currentBaseSnapshot;
    let cache = createPluginCache();
    const refreshBaseSnapshot = () => {
        const nextBaseSnapshot = readBaseSnapshot();
        if (nextBaseSnapshot === currentBaseSnapshot) {
            return;
        }
        currentBaseSnapshot = nextBaseSnapshot;
        cache = nextBaseSnapshot
            ? getPluginMetadataSnapshotCache(nextBaseSnapshot)
            : createPluginCache();
        snapshotsByWorkspace.clear();
        if (nextBaseSnapshot && nextBaseSnapshot.pluginIds === undefined) {
            snapshotsByWorkspace.set(nextBaseSnapshot.workspaceDir, nextBaseSnapshot);
        }
    };
    const resolveSnapshot = (config, workspaceDir) => {
        const current = snapshotsByWorkspace.get(workspaceDir);
        if (current &&
            isPluginMetadataSnapshotCompatible({
                snapshot: current,
                config,
                env,
                workspaceDir,
            })) {
            const snapshot = resolveConfigWideDoctorPluginMetadataSnapshot({
                snapshot: current,
                config,
                env,
            });
            snapshotsByWorkspace.set(workspaceDir, snapshot);
            return snapshot;
        }
        const snapshot = resolveConfigWideDoctorPluginMetadataSnapshot({
            snapshot: loadPluginMetadataSnapshot({
                config,
                env,
                ...(workspaceDir ? { workspaceDir } : {}),
            }),
            config,
            env,
        });
        snapshotsByWorkspace.set(workspaceDir, snapshot);
        return snapshot;
    };
    const run = (scope, operation) => {
        refreshBaseSnapshot();
        return withPluginCache(cache, () => {
            const snapshot = resolveSnapshot(scope.config, scope.workspaceDir);
            return withPluginMetadataSnapshotScope(snapshot, operation, {
                config: scope.config,
                env,
                ...(scope.workspaceDir ? { workspaceDir: scope.workspaceDir } : {}),
            });
        });
    };
    return {
        run,
        invalidate: () => {
            // Inventory repairs invalidate every derived workspace generation even
            // when updater preflight intentionally left the base snapshot absent.
            currentBaseSnapshot = undefined;
            snapshotsByWorkspace.clear();
            cache = createPluginCache();
        },
    };
}
