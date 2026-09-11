import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { sessionDeliveryChannel, sessionDeliveryOrigin, } from "../../utils/delivery-context.shared.js";
function normalizePromptRouteChannel(raw) {
    const normalized = normalizeOptionalString(raw);
    return normalized && normalized !== "none" ? normalized : undefined;
}
export function normalizeToolProgressDetail(value) {
    return value === "explain" || value === "raw" ? value : undefined;
}
export function resolvePersistedPromptProvider(entry) {
    return normalizePromptRouteChannel(sessionDeliveryChannel(entry));
}
export function resolvePersistedPromptSurface(entry) {
    return (normalizePromptRouteChannel(sessionDeliveryOrigin(entry)?.surface) ??
        resolvePersistedPromptProvider(entry));
}
