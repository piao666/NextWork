import { randomUUID } from "node:crypto";
export function createFallbackSessionEntry(patch) {
    const now = Date.now();
    return {
        sessionId: patch.sessionId ?? randomUUID(),
        updatedAt: patch.updatedAt ?? now,
        ...patch,
    };
}
export function normalizeText(value) {
    return typeof value === "string" && value.trim() ? value.trim() : null;
}
export function normalizeSessionRowChatType(value) {
    if (value === "direct" || value === "group" || value === "channel") {
        return value;
    }
    return null;
}
export function coerceSqliteNumber(value) {
    return typeof value === "bigint" ? Number(value) : value;
}
