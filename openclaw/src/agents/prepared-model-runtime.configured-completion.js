import { buildModelCatalogMergeKey, } from "@openclaw/model-catalog-core/model-catalog-refs";
export function completeConfiguredRuntimeModels(params) {
    const existing = new Map(params.configuredRuntimeModels.map((configured) => [
        buildModelCatalogMergeKey(configured.provider, configured.modelId),
        configured,
    ]));
    const completed = [];
    const seen = new Set();
    for (const ref of params.configuredModelRefs) {
        const key = buildModelCatalogMergeKey(ref.provider, ref.modelId);
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        const prepared = existing.get(key);
        const model = prepared?.model ?? params.resolveDynamicModel(ref);
        if (model) {
            completed.push({ ...ref, model });
        }
    }
    return completed;
}
