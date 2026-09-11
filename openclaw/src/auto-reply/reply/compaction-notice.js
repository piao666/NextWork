// Shared compaction formatting and user-facing notice payload helpers.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { sanitizeForLog } from "../../../packages/terminal-core/src/ansi.js";
const COMPACTION_NOTICE_TEXT = {
    start: "🧹 Compacting context...",
    end: "🧹 Compaction complete",
    incomplete: "🧹 Compaction incomplete",
    skipped: "🧹 Compaction not needed",
    memory_flush_degraded: "⚠️ Memory maintenance temporarily failed; continuing your reply.",
};
export function formatCompactionModelRef(provider, model) {
    const normalizedProvider = normalizeOptionalString(provider);
    const normalizedModel = normalizeOptionalString(model);
    if (normalizedProvider && normalizedModel) {
        return `${sanitizeForLog(normalizedProvider)}/${sanitizeForLog(normalizedModel)}`;
    }
    if (normalizedProvider) {
        return sanitizeForLog(normalizedProvider);
    }
    if (normalizedModel) {
        return sanitizeForLog(normalizedModel);
    }
    return "unknown model";
}
export function shouldNotifyUserAboutCompaction(cfg) {
    return cfg?.agents?.defaults?.compaction?.notifyUser === true;
}
export function createCompactionNoticePayload(params) {
    const payload = {
        text: params.text ?? COMPACTION_NOTICE_TEXT[params.phase],
        ...(params.currentMessageId ? { replyToId: params.currentMessageId } : {}),
        replyToCurrent: true,
        isCompactionNotice: true,
    };
    return params.applyReplyToMode ? params.applyReplyToMode(payload) : payload;
}
export function readCompactionHookMessages(value) {
    if (!Array.isArray(value)) {
        return [];
    }
    return value
        .filter((entry) => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
}
export function createCompactionHookNoticePayload(params) {
    if (params.messages.length === 0) {
        return undefined;
    }
    const payload = {
        text: params.messages.join("\n\n"),
        ...(params.currentMessageId ? { replyToId: params.currentMessageId } : {}),
        replyToCurrent: true,
        isCompactionNotice: true,
    };
    return params.applyReplyToMode ? params.applyReplyToMode(payload) : payload;
}
