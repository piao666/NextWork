/** Prefix for user-facing replacement messages when a `block` decision stops a request. */
const BLOCK_MESSAGE_PREFIX = "Your message could not be sent";
export function resolveBlockMessage(decision, params = {}) {
    const message = typeof decision.message === "string" ? decision.message.trim() : "";
    const blockedBy = params.blockedBy?.trim();
    if (message) {
        return blockedBy
            ? `${BLOCK_MESSAGE_PREFIX}: ${message} (blocked by ${blockedBy})`
            : `${BLOCK_MESSAGE_PREFIX}: ${message}`;
    }
    return blockedBy
        ? `${BLOCK_MESSAGE_PREFIX}: blocked by ${blockedBy}`
        : `${BLOCK_MESSAGE_PREFIX}: blocked`;
}
/**
 * Type guard: does this object look like a HookDecision (has `outcome` field)?
 */
export function isHookDecision(value) {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    const v = value;
    const keys = Object.keys(v);
    if (v.outcome === "pass") {
        return keys.length === 1;
    }
    if (v.outcome !== "block") {
        return false;
    }
    const allowedBlockKeys = new Set(["outcome", "reason", "message", "category", "metadata"]);
    if (keys.some((key) => !allowedBlockKeys.has(key))) {
        return false;
    }
    if (typeof v.reason !== "string" || !v.reason.trim()) {
        return false;
    }
    if ("message" in v && (typeof v.message !== "string" || !v.message.trim())) {
        return false;
    }
    if ("category" in v && (typeof v.category !== "string" || !v.category.trim())) {
        return false;
    }
    if ("metadata" in v &&
        (typeof v.metadata !== "object" || v.metadata === null || Array.isArray(v.metadata))) {
        return false;
    }
    return true;
}
