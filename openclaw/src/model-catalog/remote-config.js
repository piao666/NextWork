const DEFAULT_REMOTE_MODEL_CATALOG_URL = "https://catalog.openclaw.ai/models/v1/catalog.json";
export function isRemoteModelCatalogRefreshEnabled(config) {
    return config.models?.catalogRefresh?.enabled !== false;
}
export function resolveRemoteCatalogUrl(config) {
    return config.models?.catalogRefresh?.url?.trim() || DEFAULT_REMOTE_MODEL_CATALOG_URL;
}
