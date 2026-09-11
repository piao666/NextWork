import { normalizeModelCompat } from "../../plugins/provider-model-compat.js";
/**
 * Applies provider compatibility normalization to a resolved model record.
 */
export function normalizeResolvedProviderModel(params) {
    return normalizeModelCompat(params.model);
}
