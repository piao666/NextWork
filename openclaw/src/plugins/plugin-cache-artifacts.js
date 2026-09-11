export function createPluginCacheArtifacts() {
    return { moduleLoaders: new Map(), sources: new Map(), sourceAliases: new Map() };
}
export function createPluginRootArtifacts() {
    return {
        artifactLoadsInProgress: new Set(),
        artifacts: new Map(),
        runtimeArtifacts: new Map(),
        entryBoundaries: new Map(),
        entryPaths: new Map(),
    };
}
