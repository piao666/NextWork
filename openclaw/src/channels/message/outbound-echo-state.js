const OUTBOUND_MESSAGE_IDENTITIES_KEY = Symbol.for("openclaw.outboundMessageIdentities");
function resolveState() {
    const globalStore = globalThis;
    const existing = globalStore[OUTBOUND_MESSAGE_IDENTITIES_KEY];
    if (existing instanceof Map) {
        return existing;
    }
    const created = new Map();
    globalStore[OUTBOUND_MESSAGE_IDENTITIES_KEY] = created;
    return created;
}
// Symbol-backed state survives duplicate module instances during plugin loading.
export const outboundMessageIdentities = resolveState();
