/** Defines unsupported secret-ref surfaces and operator-facing policy messages. */
import { GENERATED_BUNDLED_CHANNEL_CONFIG_METADATA } from "../config/bundled-channel-config-metadata.generated.js";
import { isRecord } from "../utils.js";
const CORE_UNSUPPORTED_SECRETREF_SURFACE_PATTERNS = [
    "hooks.token",
    "hooks.gmail.pushToken",
    "hooks.mappings[].sessionKey",
    "auth-profiles.oauth.*",
];
const CORE_UNSUPPORTED_SECRETREF_CONFIG_CANDIDATE_PATTERNS = [
    "hooks.token",
    "hooks.gmail.pushToken",
    "hooks.mappings[].sessionKey",
];
const bundledChannelUnsupportedSecretRefSurfacePatterns = [
    ...new Set(GENERATED_BUNDLED_CHANNEL_CONFIG_METADATA.flatMap((entry) => "unsupportedSecretRefSurfacePatterns" in entry
        ? (entry.unsupportedSecretRefSurfacePatterns ?? [])
        : [])),
];
const unsupportedSecretRefSurfacePatterns = [
    ...CORE_UNSUPPORTED_SECRETREF_SURFACE_PATTERNS,
    ...bundledChannelUnsupportedSecretRefSurfacePatterns,
];
// Candidate scanning only sees openclaw.json; auth-profile-only surfaces are audited elsewhere.
const unsupportedSecretRefConfigCandidatePatterns = [
    ...CORE_UNSUPPORTED_SECRETREF_CONFIG_CANDIDATE_PATTERNS,
    ...bundledChannelUnsupportedSecretRefSurfacePatterns,
];
const parsedPatternCache = new Map();
function parseUnsupportedSecretRefSurfacePattern(pattern) {
    const cached = parsedPatternCache.get(pattern);
    if (cached) {
        return cached;
    }
    const parsed = pattern
        .split(".")
        .filter((segment) => segment.length > 0)
        .map((segment) => {
        if (segment === "*") {
            return { kind: "wildcard" };
        }
        if (segment.endsWith("[]")) {
            return {
                kind: "array",
                key: segment.slice(0, -2),
            };
        }
        return {
            kind: "key",
            key: segment,
        };
    });
    parsedPatternCache.set(pattern, parsed);
    return parsed;
}
function collectPatternCandidates(params) {
    if (params.tokenIndex >= params.tokens.length) {
        params.candidates.push({
            path: params.pathSegments.join("."),
            value: params.current,
        });
        return;
    }
    const token = params.tokens[params.tokenIndex];
    if (!token) {
        return;
    }
    if (token.kind === "wildcard") {
        if (Array.isArray(params.current)) {
            // Wildcards traverse both objects and arrays because plugin/channel configs use both
            // shapes for owner-defined maps.
            for (const [index, value] of params.current.entries()) {
                collectPatternCandidates({
                    ...params,
                    current: value,
                    tokenIndex: params.tokenIndex + 1,
                    pathSegments: [...params.pathSegments, String(index)],
                });
            }
            return;
        }
        if (!isRecord(params.current)) {
            return;
        }
        for (const [key, value] of Object.entries(params.current)) {
            collectPatternCandidates({
                ...params,
                current: value,
                tokenIndex: params.tokenIndex + 1,
                pathSegments: [...params.pathSegments, key],
            });
        }
        return;
    }
    if (!isRecord(params.current)) {
        return;
    }
    if (token.kind === "array") {
        if (!Object.hasOwn(params.current, token.key)) {
            return;
        }
        const value = params.current[token.key];
        if (!Array.isArray(value)) {
            return;
        }
        // Array tokens preserve the named field in the reported path, matching config dot-paths.
        for (const [index, entry] of value.entries()) {
            collectPatternCandidates({
                ...params,
                current: entry,
                tokenIndex: params.tokenIndex + 1,
                pathSegments: [...params.pathSegments, token.key, String(index)],
            });
        }
        return;
    }
    if (!Object.hasOwn(params.current, token.key)) {
        return;
    }
    collectPatternCandidates({
        ...params,
        current: params.current[token.key],
        tokenIndex: params.tokenIndex + 1,
        pathSegments: [...params.pathSegments, token.key],
    });
}
/**
 * Returns canonical config/auth-profile path patterns that do not support SecretRef values.
 */
function listUnsupportedSecretRefSurfacePatterns() {
    return [...unsupportedSecretRefSurfacePatterns];
}
/**
 * Finds configured openclaw.json values whose surfaces currently reject SecretRef objects.
 */
function collectUnsupportedSecretRefConfigCandidates(raw) {
    if (!isRecord(raw)) {
        return [];
    }
    const candidates = [];
    for (const pattern of unsupportedSecretRefConfigCandidatePatterns) {
        collectPatternCandidates({
            current: raw,
            tokens: parseUnsupportedSecretRefSurfacePattern(pattern),
            tokenIndex: 0,
            pathSegments: [],
            candidates,
        });
    }
    return candidates;
}
export const unsupportedSecretRefSurfacePolicy = {
    listPatterns: listUnsupportedSecretRefSurfacePatterns,
    collectConfigCandidates: collectUnsupportedSecretRefConfigCandidates,
};
