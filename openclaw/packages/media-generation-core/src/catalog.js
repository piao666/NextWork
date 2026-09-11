// Media Generation Core module implements catalog behavior.
import { normalizeUniqueTrimmedStringList } from "@openclaw/normalization-core/string-normalization";
/** Return unique configured models with default model first when present. */
function uniqueModels(provider) {
    return normalizeUniqueTrimmedStringList([provider.defaultModel, ...(provider.models ?? [])]);
}
/** Synthesize static catalog entries from provider metadata. */
export function synthesizeMediaGenerationCatalogEntries(params) {
    const defaultModel = normalizeUniqueTrimmedStringList([params.provider.defaultModel])[0];
    return uniqueModels(params.provider).map((model) => {
        const modelCatalogEntry = params.provider.catalogByModel?.[model];
        const entry = {
            kind: params.kind,
            provider: params.provider.id,
            model,
            source: "static",
            capabilities: modelCatalogEntry?.capabilities ?? params.provider.capabilities,
        };
        if (params.provider.label) {
            entry.label = params.provider.label;
        }
        if (model === defaultModel) {
            entry.default = true;
        }
        const modes = modelCatalogEntry?.modes ?? params.modes;
        if (modes) {
            entry.modes = modes;
        }
        return entry;
    });
}
/** Return unique model ids exposed by a media generation provider. */
export function listMediaGenerationProviderModels(provider) {
    return uniqueModels(provider);
}
