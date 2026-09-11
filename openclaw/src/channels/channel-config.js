/**
 * Channel config matching helpers.
 *
 * Resolves direct, parent, normalized, and wildcard config entries with match metadata.
 */
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { normalizeUniqueSingleOrTrimmedStringList } from "@openclaw/normalization-core/string-normalization";
/** Copies match metadata onto resolved channel config output. */
export function applyChannelMatchMeta(result, match) {
    if (match.matchKey && match.matchSource) {
        result.matchKey = match.matchKey;
        result.matchSource = match.matchSource;
    }
    return result;
}
/** Resolves a matched entry and preserves the config key that selected it. */
export function resolveChannelMatchConfig(match, resolveEntry) {
    if (!match.entry) {
        return null;
    }
    return applyChannelMatchMeta(resolveEntry(match.entry), match);
}
/** Normalizes human channel names into config-safe slugs. */
export function normalizeChannelSlug(value) {
    return normalizeLowercaseStringOrEmpty(value)
        .replace(/^#/, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}
/** Builds unique config lookup keys from optional channel/account identifiers. */
export function buildChannelKeyCandidates(...keys) {
    return normalizeUniqueSingleOrTrimmedStringList(keys);
}
/** Finds a direct channel entry and separately carries a wildcard fallback candidate. */
export function resolveChannelEntryMatch(params) {
    const entries = params.entries ?? {};
    const match = {};
    for (const key of params.keys) {
        if (!Object.hasOwn(entries, key)) {
            continue;
        }
        match.entry = entries[key];
        match.key = key;
        break;
    }
    if (params.wildcardKey && Object.hasOwn(entries, params.wildcardKey)) {
        match.wildcardEntry = entries[params.wildcardKey];
        match.wildcardKey = params.wildcardKey;
    }
    return match;
}
/** Resolves config entry precedence: direct, normalized direct, parent, normalized parent, wildcard. */
export function resolveChannelEntryMatchWithFallback(params) {
    const direct = resolveChannelEntryMatch({
        entries: params.entries,
        keys: params.keys,
        wildcardKey: params.wildcardKey,
    });
    if (direct.entry && direct.key) {
        return { ...direct, matchKey: direct.key, matchSource: "direct" };
    }
    const normalizeKey = params.normalizeKey;
    if (normalizeKey) {
        const normalizedKeys = params.keys.map((key) => normalizeKey(key)).filter(Boolean);
        if (normalizedKeys.length > 0) {
            for (const [entryKey, entry] of Object.entries(params.entries ?? {})) {
                const normalizedEntry = normalizeKey(entryKey);
                if (normalizedEntry && normalizedKeys.includes(normalizedEntry)) {
                    return {
                        ...direct,
                        entry,
                        key: entryKey,
                        matchKey: entryKey,
                        matchSource: "direct",
                    };
                }
            }
        }
    }
    const parentKeys = params.parentKeys ?? [];
    if (parentKeys.length > 0) {
        const parent = resolveChannelEntryMatch({ entries: params.entries, keys: parentKeys });
        if (parent.entry && parent.key) {
            return {
                ...direct,
                entry: parent.entry,
                key: parent.key,
                parentEntry: parent.entry,
                parentKey: parent.key,
                matchKey: parent.key,
                matchSource: "parent",
            };
        }
        if (normalizeKey) {
            const normalizedParentKeys = parentKeys.map((key) => normalizeKey(key)).filter(Boolean);
            if (normalizedParentKeys.length > 0) {
                for (const [entryKey, entry] of Object.entries(params.entries ?? {})) {
                    const normalizedEntry = normalizeKey(entryKey);
                    if (normalizedEntry && normalizedParentKeys.includes(normalizedEntry)) {
                        return {
                            ...direct,
                            entry,
                            key: entryKey,
                            parentEntry: entry,
                            parentKey: entryKey,
                            matchKey: entryKey,
                            matchSource: "parent",
                        };
                    }
                }
            }
        }
    }
    if (direct.wildcardEntry && direct.wildcardKey) {
        return {
            ...direct,
            entry: direct.wildcardEntry,
            key: direct.wildcardKey,
            matchKey: direct.wildcardKey,
            matchSource: "wildcard",
        };
    }
    return direct;
}
/** Resolves nested allowlists where an inner list only applies after the outer list matches. */
export function resolveNestedAllowlistDecision(params) {
    if (!params.outerConfigured) {
        return true;
    }
    if (!params.outerMatched) {
        return false;
    }
    if (!params.innerConfigured) {
        return true;
    }
    return params.innerMatched;
}
