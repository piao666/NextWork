import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { SESSION_AGENT_ATTENTION_ICON_IDS, } from "../../packages/gateway-protocol/src/session-agent-status.js";
import { renderUserFacingText } from "../agents/embedded-agent-helpers/user-facing-text.js";
const SESSION_AGENT_STATUS_NOTE_MAX_CHARS = 120;
const SESSION_AGENT_STATUS_DEFAULT_TTL_MINUTES = 30;
export const SESSION_AGENT_STATUS_MAX_TTL_MINUTES = 120;
const ATTENTION_ICON_IDS = new Set(SESSION_AGENT_ATTENTION_ICON_IDS);
export function isSessionAgentAttentionIconId(value) {
    return typeof value === "string" && ATTENTION_ICON_IDS.has(value);
}
export function sanitizeSessionAgentStatusNote(value) {
    const normalized = renderUserFacingText(value, { errorContext: true })
        .replace(/\s+/g, " ")
        .trim();
    return truncateUtf16Safe(normalized, SESSION_AGENT_STATUS_NOTE_MAX_CHARS).trimEnd();
}
export function resolveActiveSessionAgentStatus(status, now) {
    if (!status ||
        !status.note.trim() ||
        !Number.isFinite(status.expiresAt) ||
        status.expiresAt <= now) {
        return undefined;
    }
    if (status.attention !== undefined && !isSessionAgentAttentionIconId(status.attention)) {
        return undefined;
    }
    return status;
}
export function sessionAgentStatusExpiresAt(now, ttlMinutes) {
    const ttl = ttlMinutes ?? SESSION_AGENT_STATUS_DEFAULT_TTL_MINUTES;
    return now + ttl * 60000;
}
