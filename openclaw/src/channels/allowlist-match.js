/**
 * Channel allowlist matching primitives.
 *
 * Compiles normalized allowlists and records match metadata for diagnostics.
 */
import { normalizeLowercaseStringOrEmpty, normalizeOptionalLowercaseString, } from "@openclaw/normalization-core/string-coerce";
/** Formats match metadata for diagnostics without leaking channel-specific text. */
export function formatAllowlistMatchMeta(match) {
    return `matchKey=${match?.matchKey ?? "none"} matchSource=${match?.matchSource ?? "none"}`;
}
/** Compiles normalized allowlist entries and records wildcard presence. */
export function compileAllowlist(entries) {
    const set = new Set(entries.filter(Boolean));
    return {
        set,
        wildcard: set.has("*"),
    };
}
function compileSimpleAllowlist(entries) {
    return compileAllowlist(entries
        .map((entry) => normalizeOptionalLowercaseString(String(entry)))
        .filter((entry) => Boolean(entry)));
}
export function resolveAllowlistCandidates(params) {
    for (const candidate of params.candidates) {
        if (!candidate.value) {
            continue;
        }
        if (params.compiledAllowlist.set.has(candidate.value)) {
            return {
                allowed: true,
                matchKey: candidate.value,
                matchSource: candidate.source,
            };
        }
    }
    return { allowed: false };
}
/** Applies wildcard and empty-list semantics before candidate matching. */
export function resolveCompiledAllowlistMatch(params) {
    if (params.compiledAllowlist.set.size === 0) {
        return { allowed: false };
    }
    if (params.compiledAllowlist.wildcard) {
        return { allowed: true, matchKey: "*", matchSource: "wildcard" };
    }
    return resolveAllowlistCandidates(params);
}
/** Convenience wrapper for callers that do not need to reuse a compiled list. */
export function resolveAllowlistMatchByCandidates(params) {
    return resolveCompiledAllowlistMatch({
        compiledAllowlist: compileAllowlist(params.allowList),
        candidates: params.candidates,
    });
}
/** Matches simple sender id/name allowlists used by legacy channel config. */
export function resolveAllowlistMatchSimple(params) {
    const allowFrom = compileSimpleAllowlist(params.allowFrom);
    if (allowFrom.set.size === 0) {
        return { allowed: false };
    }
    if (allowFrom.wildcard) {
        return { allowed: true, matchKey: "*", matchSource: "wildcard" };
    }
    const senderId = normalizeLowercaseStringOrEmpty(params.senderId);
    const senderName = normalizeOptionalLowercaseString(params.senderName);
    return resolveAllowlistCandidates({
        compiledAllowlist: allowFrom,
        candidates: [
            { value: senderId, source: "id" },
            ...(params.allowNameMatching === true && senderName
                ? [{ value: senderName, source: "name" }]
                : []),
        ],
    });
}
