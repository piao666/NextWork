/** Evaluates one supplemental context item against mode, kind, and sender allowlist state. */
export function evaluateSupplementalContextVisibility(params) {
    if (params.mode === "all") {
        return { include: true, reason: "mode_all" };
    }
    if (params.senderAllowed) {
        return { include: true, reason: "sender_allowed" };
    }
    if (params.mode === "allowlist_quote" && params.kind === "quote") {
        return { include: true, reason: "quote_override" };
    }
    // Fail closed: unknown or non-matching policy combinations must omit
    // supplemental context rather than leaking sender history/thread data.
    return { include: false, reason: "blocked" };
}
/** Boolean shorthand for callers that do not need the audit reason. */
export function shouldIncludeSupplementalContext(params) {
    return evaluateSupplementalContextVisibility(params).include;
}
/** Filters supplemental context items and reports how many were omitted by visibility policy. */
export function filterSupplementalContextItems(params) {
    const items = params.items.filter((item) => shouldIncludeSupplementalContext({
        mode: params.mode,
        kind: params.kind,
        senderAllowed: params.isSenderAllowed(item),
    }));
    return {
        items,
        omitted: params.items.length - items.length,
    };
}
