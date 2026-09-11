/** Adapts the shared configured-model projection to CLI provider aliases. */
import { resolveConfiguredModelEntries } from "../../agents/configured-model-entries.js";
import { createModelCatalogProviderAliasCanonicalizer } from "./provider-aliases.js";
const DISPLAY_MODEL_PARSE_OPTIONS = { allowPluginNormalization: false };
export function resolveConfiguredEntries(cfg, metadataSnapshot, agentId) {
    const canonicalizer = createModelCatalogProviderAliasCanonicalizer({ cfg, metadataSnapshot });
    return resolveConfiguredModelEntries({
        cfg,
        agentId,
        ...DISPLAY_MODEL_PARSE_OPTIONS,
        canonicalizeRef: canonicalizer.ref,
    });
}
