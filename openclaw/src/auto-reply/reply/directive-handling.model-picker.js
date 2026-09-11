// Builds model picker choices and endpoint labels for model directives.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { findNormalizedProviderValue, normalizeProviderId } from "../../agents/model-selection.js";
/** Resolves optional endpoint/API labels for a provider in picker details. */
export function resolveProviderEndpointLabel(provider, cfg) {
    const normalized = normalizeProviderId(provider);
    const providers = (cfg.models?.providers ?? {});
    const entry = findNormalizedProviderValue(providers, normalized);
    const endpoint = normalizeOptionalString(entry?.baseUrl);
    const api = normalizeOptionalString(entry?.api);
    return {
        endpoint: endpoint || undefined,
        api: api || undefined,
    };
}
