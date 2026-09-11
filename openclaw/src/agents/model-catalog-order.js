import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
/**
 * Provider catalogs declare models strongest-first. Preserve that owner order
 * after registry/config merges instead of falling back to alphabetical names.
 */
export function assignProviderModelOrder(entries, existingEntries = [], options = {}) {
    const orderByModel = new Map();
    const nextOrderByProvider = new Map();
    for (const entry of existingEntries) {
        if (entry.providerOrder === undefined) {
            continue;
        }
        const provider = normalizeProviderId(entry.provider);
        const key = `${provider}/${entry.id.trim().toLowerCase()}`;
        orderByModel.set(key, entry.providerOrder);
        nextOrderByProvider.set(provider, Math.max(nextOrderByProvider.get(provider) ?? 0, entry.providerOrder + 1));
    }
    return entries.map((entry) => {
        const provider = normalizeProviderId(entry.provider);
        const key = `${provider}/${entry.id.trim().toLowerCase()}`;
        const existingOrder = orderByModel.get(key);
        if (existingOrder !== undefined) {
            return { ...entry, providerOrder: existingOrder };
        }
        if (options.appendUnknown === false) {
            return entry;
        }
        const providerOrder = nextOrderByProvider.get(provider) ?? 0;
        nextOrderByProvider.set(provider, providerOrder + 1);
        orderByModel.set(key, providerOrder);
        return { ...entry, providerOrder };
    });
}
export function compareModelCatalogEntries(a, b) {
    const providerComparison = normalizeProviderId(a.provider).localeCompare(normalizeProviderId(b.provider));
    if (providerComparison !== 0) {
        return providerComparison;
    }
    const orderComparison = (a.providerOrder ?? Number.MAX_SAFE_INTEGER) - (b.providerOrder ?? Number.MAX_SAFE_INTEGER);
    return orderComparison || a.id.localeCompare(b.id) || a.name.localeCompare(b.name);
}
