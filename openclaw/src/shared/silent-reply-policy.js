// Silent reply policy helpers decide when automated replies should be suppressed.
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
const DEFAULT_SILENT_REPLY_POLICY = {
    direct: "disallow",
    group: "allow",
    internal: "allow",
};
/** Classifies a reply context for silent-reply policy from explicit type, session key, or surface. */
export function classifySilentReplyConversationType(params) {
    if (params.conversationType) {
        return params.conversationType;
    }
    const normalizedSessionKey = normalizeLowercaseStringOrEmpty(params.sessionKey);
    if (normalizedSessionKey.includes(":group:") || normalizedSessionKey.includes(":channel:")) {
        return "group";
    }
    if (normalizedSessionKey.includes(":direct:") || normalizedSessionKey.includes(":dm:")) {
        return "direct";
    }
    const normalizedSurface = normalizeLowercaseStringOrEmpty(params.surface);
    if (normalizedSurface === "webchat") {
        return "direct";
    }
    return "internal";
}
/** Resolves silent-reply policy with surface overrides while keeping direct replies audible. */
export function resolveSilentReplyPolicyFromPolicies(params) {
    if (params.conversationType === "direct") {
        // Direct chats must never be silently swallowed, regardless of config overlays.
        return "disallow";
    }
    return (params.surfacePolicy?.[params.conversationType] ??
        params.defaultPolicy?.[params.conversationType] ??
        DEFAULT_SILENT_REPLY_POLICY[params.conversationType]);
}
