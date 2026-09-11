// Routing treats group and channel peers as compatible because several chat
// platforms expose broadcast-like group spaces with either label.
export function peerKindMatches(bindingKind, scopeKind) {
    if (bindingKind === scopeKind) {
        return true;
    }
    return ((bindingKind === "group" && scopeKind === "channel") ||
        (bindingKind === "channel" && scopeKind === "group"));
}
