// Node match helpers score and select nodes from names, ids, and addresses.
import { normalizeLowercaseStringOrEmpty, normalizeOptionalLowercaseString, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
/** Normalizes human node names into stable lookup keys for fuzzy CLI/API matching. */
function normalizeNodeKey(value) {
    // Emoji components can also be marks (variation selectors and keycaps); drop
    // them so decorated and plain display-name selectors stay equivalent.
    // Retain script marks only when attached to a surviving letter/number; marks
    // on stripped emoji or symbols must not become invisible selector bytes.
    const normalized = normalizeLowercaseStringOrEmpty(value.normalize("NFC"))
        .replace(/(?=\p{M})\p{Emoji_Component}/gu, "")
        .replace(/(?<![\p{L}\p{M}\p{N}])\p{M}+/gu, "");
    return normalized
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
        .replace(/^-+/, "")
        .replace(/-+$/, "");
}
function compactNormalizedNodeKey(value) {
    return value.replace(/-/g, "");
}
function listKnownNodes(nodes) {
    return nodes
        .map((n) => n.displayName || n.remoteIp || n.nodeId)
        .filter(Boolean)
        .join(", ");
}
function formatNodeCandidateLabel(node) {
    const label = node.displayName || node.remoteIp || node.nodeId;
    const details = [`node=${node.nodeId}`];
    const clientId = normalizeOptionalString(node.clientId);
    if (clientId) {
        details.push(`client=${clientId}`);
    }
    return `${label} [${details.join(", ")}]`;
}
function isCurrentOpenClawClient(clientId) {
    const normalized = normalizeOptionalLowercaseString(clientId) ?? "";
    return normalized.startsWith("openclaw-");
}
function isLegacyClawdbotClient(clientId) {
    const normalized = normalizeOptionalLowercaseString(clientId) ?? "";
    return normalized.startsWith("clawdbot-") || normalized.startsWith("moldbot-");
}
function pickPreferredLegacyMigrationMatch(matches) {
    const current = matches.filter((match) => isCurrentOpenClawClient(match.clientId));
    if (current.length !== 1) {
        return undefined;
    }
    const legacyCount = matches.filter((match) => isLegacyClawdbotClient(match.clientId)).length;
    if (legacyCount === 0 || current.length + legacyCount !== matches.length) {
        return undefined;
    }
    // During Clawdbot -> OpenClaw migration, a unique current client should win only
    // when every other tie is a known legacy client for the same human-facing node.
    return current[0];
}
function resolveMatchScore(node, query, queryNormalized, allowCompactDisplayName) {
    // Match class outranks selection heuristics: exact ids beat IPs, names, and id prefixes.
    if (node.nodeId === query) {
        return 4000;
    }
    if (typeof node.remoteIp === "string" && node.remoteIp === query) {
        return 3000;
    }
    const name = typeof node.displayName === "string" ? node.displayName : "";
    const nameNormalized = name ? normalizeNodeKey(name) : "";
    if (nameNormalized && nameNormalized === queryNormalized) {
        return 2000;
    }
    if (allowCompactDisplayName &&
        nameNormalized &&
        compactNormalizedNodeKey(nameNormalized) === compactNormalizedNodeKey(queryNormalized)) {
        return 1900;
    }
    if (query.length >= 6 && node.nodeId.startsWith(query)) {
        return 1000;
    }
    return 0;
}
function scoreNodeCandidate(node, matchScore) {
    let score = matchScore;
    if (node.connected === true) {
        score += 100;
    }
    if (isCurrentOpenClawClient(node.clientId)) {
        score += 10;
    }
    else if (isLegacyClawdbotClient(node.clientId)) {
        score -= 10;
    }
    return score;
}
function resolveScoredMatches(nodes, query, allowCompactDisplayName) {
    const trimmed = normalizeOptionalString(query);
    if (!trimmed) {
        return [];
    }
    const normalized = normalizeNodeKey(trimmed);
    return nodes
        .map((node) => {
        const matchScore = resolveMatchScore(node, trimmed, normalized, allowCompactDisplayName);
        if (matchScore === 0) {
            return null;
        }
        return {
            node,
            matchScore,
            selectionScore: scoreNodeCandidate(node, matchScore),
        };
    })
        .filter((entry) => entry !== null);
}
/** Resolves a single node id or throws an operator-readable unknown/ambiguous-node error. */
export function resolveNodeIdFromCandidates(nodes, query, allowCompactDisplayName = false) {
    const q = query.trim();
    if (!q) {
        throw new Error("node required");
    }
    const rawMatches = resolveScoredMatches(nodes, q, allowCompactDisplayName);
    if (rawMatches.length === 1) {
        return rawMatches[0]?.node.nodeId ?? "";
    }
    if (rawMatches.length === 0) {
        const known = listKnownNodes(nodes);
        throw new Error(`unknown node: ${q}${known ? ` (known: ${known})` : ""}`);
    }
    const topMatchScore = Math.max(...rawMatches.map((match) => match.matchScore));
    const strongestMatches = rawMatches.filter((match) => match.matchScore === topMatchScore);
    if (strongestMatches.length === 1) {
        return strongestMatches[0]?.node.nodeId ?? "";
    }
    // Only after the strongest match class is isolated do operational tie-breakers
    // like connected state and current-client preference choose a winner.
    const topSelectionScore = Math.max(...strongestMatches.map((match) => match.selectionScore));
    const matches = strongestMatches.filter((match) => match.selectionScore === topSelectionScore);
    if (matches.length === 1) {
        return matches[0]?.node.nodeId ?? "";
    }
    const preferred = pickPreferredLegacyMigrationMatch(matches.map((match) => match.node));
    if (preferred) {
        return preferred.nodeId;
    }
    throw new Error(`ambiguous node: ${q} (matches: ${matches.map((match) => formatNodeCandidateLabel(match.node)).join(", ")})`);
}
