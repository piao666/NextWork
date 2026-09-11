import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
export function normalizeTerminalChatSendAckStatus(status) {
    const normalized = normalizeLowercaseStringOrEmpty(status);
    return normalized === "ok" || normalized === "timeout" || normalized === "error"
        ? normalized
        : undefined;
}
