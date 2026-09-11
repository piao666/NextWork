import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
export function isSurfaceGroupKey(key) {
    return key.includes(":group:") || key.includes(":channel:");
}
export function isLegacyGroupKey(key, surfaces = []) {
    const trimmed = key.trim();
    if (!trimmed) {
        return false;
    }
    const lower = normalizeLowercaseStringOrEmpty(trimmed);
    if (lower.startsWith("group:") || lower.startsWith("channel:")) {
        return true;
    }
    for (const surface of surfaces) {
        if (surface.isLegacyGroupSessionKey?.(trimmed)) {
            return true;
        }
    }
    return false;
}
