import { planManifestModelCatalogRows, } from "./manifest-planner.js";
import { getRemoteModelCatalogProviderOverlay } from "./remote-overlay.js";
export { loadOpenClawProviderIndex } from "./provider-index/index.js";
export { planManifestModelCatalogSuppressions } from "./manifest-planner.js";
export function planEffectiveModelCatalogRows(params) {
    return planManifestModelCatalogRows({
        registry: params.registry,
        ...(params.providerFilter ? { providerFilter: params.providerFilter } : {}),
        ...(params.providerFilters ? { providerFilters: params.providerFilters } : {}),
        ...(params.mergeKeyFilter ? { mergeKeyFilter: params.mergeKeyFilter } : {}),
        resolveRemoteProvider: (provider) => getRemoteModelCatalogProviderOverlay(params.config, provider),
        ...(params.selection ? { selection: params.selection } : {}),
    });
}
