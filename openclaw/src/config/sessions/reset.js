// Reset helpers classify session keys and route reset config by session/channel type.
import { normalizeLowercaseStringOrEmpty, normalizeOptionalLowercaseString, } from "@openclaw/normalization-core/string-coerce";
import { resolveLoadedSessionThreadInfo } from "../../channels/plugins/session-thread-info-loaded.js";
import { normalizeMessageChannel } from "../../utils/message-channel.js";
/** Public reset policy exports plus helpers that classify direct, group, and thread sessions. */
export { evaluateSessionFreshness, resolveSessionResetPolicy, } from "./reset-policy.js";
const GROUP_SESSION_MARKERS = [":group:", ":channel:"];
/** Returns true when a session key is known to represent a thread. */
function isThreadSessionKey(sessionKey) {
    return Boolean(resolveLoadedSessionThreadInfo(sessionKey).threadId);
}
export function resolveSessionResetType(params) {
    // Thread wins over group because thread-specific reset policy should apply to grouped replies.
    if (params.isThread || isThreadSessionKey(params.sessionKey)) {
        return "thread";
    }
    if (params.isGroup) {
        return "group";
    }
    const normalized = normalizeLowercaseStringOrEmpty(params.sessionKey);
    if (GROUP_SESSION_MARKERS.some((marker) => normalized.includes(marker))) {
        return "group";
    }
    return "direct";
}
export function resolveThreadFlag(params) {
    if (params.messageThreadId != null) {
        return true;
    }
    if (params.threadLabel?.trim()) {
        return true;
    }
    if (params.threadStarterBody?.trim()) {
        return true;
    }
    if (params.parentSessionKey?.trim()) {
        return true;
    }
    return isThreadSessionKey(params.sessionKey);
}
export function resolveChannelResetConfig(params) {
    const resetByChannel = params.sessionCfg?.resetByChannel;
    if (!resetByChannel) {
        return undefined;
    }
    const normalized = normalizeMessageChannel(params.channel);
    const fallback = normalizeOptionalLowercaseString(params.channel);
    // Channel ids can arrive as public message-channel names or raw provider keys.
    const key = normalized ?? fallback;
    if (!key) {
        return undefined;
    }
    return resetByChannel[key];
}
