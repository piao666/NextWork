const CONDITIONAL_UNREAD_ACK_ALLOWED_KEYS = new Set([
    "agentId",
    "expectedLifecycleRevision",
    "expectedMarkedUnreadAt",
    "expectedSessionId",
    "key",
    "unread",
]);
function hasOtherMutation(patch) {
    return Object.entries(patch).some(([key, value]) => value !== undefined && !CONDITIONAL_UNREAD_ACK_ALLOWED_KEYS.has(key));
}
export function validateSessionUnreadAck(patch, target) {
    if (target.expectedMarkedUnreadAt === undefined) {
        return undefined;
    }
    if (patch.unread === false && !hasOtherMutation(patch)) {
        return undefined;
    }
    return "expectedMarkedUnreadAt requires unread=false as the only mutation.";
}
export function resolveSessionUnreadAck(entry, patch) {
    const { expectedMarkedUnreadAt } = patch;
    if (patch.unread !== false || hasOtherMutation(patch) || expectedMarkedUnreadAt === undefined) {
        return { kind: "apply" };
    }
    if (!entry) {
        return { kind: "missing" };
    }
    return (entry.markedUnreadAt ?? null) === expectedMarkedUnreadAt
        ? { kind: "apply" }
        : { kind: "stale", entry };
}
