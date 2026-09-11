export function createPluginCacheMetadata() {
    return {
        metadata: {
            current: {
                snapshot: undefined,
                owner: "operation",
                configFingerprint: undefined,
                compatiblePolicyHashes: undefined,
                compatibleConfigFingerprints: undefined,
                manifestModelIdNormalizationRecords: undefined,
                revision: Symbol("plugin-metadata-snapshot"),
                configIdentities: new WeakSet(),
            },
            snapshots: new Map(),
            discovery: new Map(),
            projections: new WeakMap(),
            projectionSources: new WeakMap(),
            completions: new WeakMap(),
            indexFingerprints: new WeakMap(),
            channelAdapters: new WeakMap(),
            bundledChannelCatalogs: new Map(),
            staticCatalogStates: new WeakMap(),
            modelSuppressionResolvers: new WeakMap(),
        },
    };
}
