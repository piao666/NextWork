import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
/** Join provider and model into the canonical provider/model key. */
export function modelKey(provider, model) {
    const providerId = provider.trim();
    const modelId = model.trim();
    if (!providerId) {
        return modelId;
    }
    if (!modelId) {
        return providerId;
    }
    return normalizeLowercaseStringOrEmpty(modelId).startsWith(`${normalizeLowercaseStringOrEmpty(providerId)}/`)
        ? modelId
        : `${providerId}/${modelId}`;
}
