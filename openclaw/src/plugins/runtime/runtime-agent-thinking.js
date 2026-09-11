export function resolveRuntimeThinkingCatalog(params, buildConfiguredCatalog) {
    if (params.catalog) {
        return params.catalog;
    }
    const configuredCatalog = buildConfiguredCatalog();
    return configuredCatalog.length > 0 ? configuredCatalog : undefined;
}
