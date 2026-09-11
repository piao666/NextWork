const activity = new Map();
function keyFor(channel, accountId) {
    // Account ids are normalized before keying so omitted/blank ids share the default account slot.
    return `${channel}:${accountId || "default"}`;
}
function ensureEntry(channel, accountId) {
    const key = keyFor(channel, accountId);
    const existing = activity.get(key);
    if (existing) {
        return existing;
    }
    const created = { inboundAt: null, outboundAt: null };
    activity.set(key, created);
    return created;
}
/** Records the latest inbound or outbound activity timestamp for a channel/account. */
export function recordChannelActivity(params) {
    const at = typeof params.at === "number" ? params.at : Date.now();
    const accountId = params.accountId?.trim() || "default";
    const entry = ensureEntry(params.channel, accountId);
    if (params.direction === "inbound") {
        entry.inboundAt = at;
    }
    if (params.direction === "outbound") {
        entry.outboundAt = at;
    }
}
/** Returns the latest known inbound/outbound activity timestamps for a channel/account. */
export function getChannelActivity(params) {
    const accountId = params.accountId?.trim() || "default";
    return (activity.get(keyFor(params.channel, accountId)) ?? {
        inboundAt: null,
        outboundAt: null,
    });
}
