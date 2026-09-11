/** Restores retired cron migration inputs that canonical config migration intentionally strips. */
export function withLegacyConfig(config, legacyConfig) {
    const legacyCron = legacyConfig?.cron;
    if (!legacyCron ||
        (!Object.hasOwn(legacyCron, "store") && !Object.hasOwn(legacyCron, "webhook"))) {
        return config;
    }
    return {
        ...config,
        cron: {
            ...config.cron,
            ...(Object.hasOwn(legacyCron, "store") ? { store: legacyCron.store } : {}),
            ...(Object.hasOwn(legacyCron, "webhook") ? { webhook: legacyCron.webhook } : {}),
        },
    };
}
/** Isolates the trusted partition selector from a partially valid legacy config. */
export function retainStoreConfig(config) {
    const cron = config?.cron;
    if (typeof cron?.store !== "string" || !cron.store.trim()) {
        return undefined;
    }
    return {
        cron: {
            store: cron.store,
            ...(Object.hasOwn(cron, "webhook") ? { webhook: cron.webhook } : {}),
        },
    };
}
