export function createPluginCacheManagement() {
    return {
        installRecords: new Map(),
        persistedInstalledIndex: new Map(),
        dependencyStatus: new WeakMap(),
    };
}
