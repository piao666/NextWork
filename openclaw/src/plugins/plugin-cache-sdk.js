function createPluginSdkHostFacts() {
    return {
        workspaceExports: new Map(),
        subpathsByOwner: new Map(),
        aliasesByOwner: new Map(),
        bundledAliasesByMode: new Map(),
        workspaceAliasesByMode: new Map(),
    };
}
/** Derived SDK facts share the plugin cache lifetime; none owns a separate expiry. */
export function createPluginCacheSdk() {
    return {
        hosts: new Map(),
        contexts: new Map(),
        packageNames: new Map(),
        packageSearches: new Map(),
        argvDirectories: new Map(),
        devSourceRoots: new Map(),
        bundledPackages: new Map(),
        runtimeModules: new Map(),
        usableDistArtifacts: new Map(),
        normalizedJitiAliases: new Map(),
        aliasFacts: new WeakMap(),
        mergedAliases: new WeakMap(),
        native: {
            sdkProviders: new Map(),
            aliases: new Map(),
            aliasesByMap: new WeakMap(),
            registeredHosts: new Set(),
            hostRoots: new Map(),
            nearestPackageRoots: new Map(),
            loaderPackageRoots: new Map(),
            allowedParentRoots: new Map(),
        },
    };
}
export function getPluginSdkHostFacts(cache, packageRoot) {
    let facts = cache.hosts.get(packageRoot);
    if (!facts) {
        facts = createPluginSdkHostFacts();
        cache.hosts.set(packageRoot, facts);
    }
    return facts;
}
