// Session visibility helpers decide which plugin sessions appear in user-facing lists.
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "../../packages/normalization-core/src/string-coerce.js";
import { createSessionVisibilityDecisionChecker, listSpawnedSessionKeysWithResult, logSessionOwnershipLookupFailure, renderSessionVisibilityDenial, resolveIncognitoSessionAccessDecision, sessionOwnershipLookupDenied, } from "./session-visibility-internal.js";
const scopedSessionAccessProviders = new Set();
function registerScopedSessionAccessProvider(provider) {
    scopedSessionAccessProviders.add(provider);
    return () => scopedSessionAccessProviders.delete(provider);
}
function resolveScopedSessionAccess(request) {
    // Incognito transcripts must never be re-persisted through another session,
    // including host-scoped access paths that bypass normal visibility policy.
    if (resolveIncognitoSessionAccessDecision(request.targetSessionKey)) {
        return undefined;
    }
    for (const provider of scopedSessionAccessProviders) {
        try {
            const grant = provider(request);
            const expectedSessionId = normalizeOptionalString(grant?.expectedSessionId);
            if (expectedSessionId) {
                return { expectedSessionId };
            }
        }
        catch {
            // Access providers fail closed; normal visibility evaluation still runs.
        }
    }
    return undefined;
}
/** Public compatibility wrapper; direct guards use the richer private result. */
export async function listSpawnedSessionKeys(params) {
    const result = await listSpawnedSessionKeysWithResult(params);
    if (!result.ok) {
        logSessionOwnershipLookupFailure({
            requesterSessionKey: params.requesterSessionKey,
            failure: result.error,
        });
        return new Set();
    }
    return result.value;
}
/** Resolve configured session-tool visibility, defaulting invalid or missing values to tree. */
export function resolveSessionToolsVisibility(cfg) {
    const raw = cfg.tools?.sessions
        ?.visibility;
    const value = normalizeLowercaseStringOrEmpty(raw);
    if (value === "self" || value === "tree" || value === "agent" || value === "all") {
        return value;
    }
    return "tree";
}
/** Resolve visibility after applying sandbox clamps for spawned-session-only agents. */
export function resolveEffectiveSessionToolsVisibility(params) {
    const visibility = resolveSessionToolsVisibility(params.cfg);
    if (!params.sandboxed) {
        return visibility;
    }
    const sandboxClamp = params.cfg.agents?.defaults?.sandbox?.sessionToolsVisibility ?? "spawned";
    if (sandboxClamp === "spawned" && visibility !== "tree") {
        return "tree";
    }
    return visibility;
}
/** Resolve sandbox-specific session visibility clamp for agent defaults. */
export function resolveSandboxSessionToolsVisibility(cfg) {
    return cfg.agents?.defaults?.sandbox?.sessionToolsVisibility ?? "spawned";
}
function compileAgentAllowPattern(pattern) {
    const raw = normalizeOptionalString(pattern) ?? "";
    if (!raw) {
        return { kind: "deny" };
    }
    if (raw === "*") {
        return { kind: "all" };
    }
    if (!raw.includes("*")) {
        return { kind: "exact", value: raw };
    }
    const parts = raw.toLowerCase().split("*");
    return {
        kind: "wildcard",
        first: parts[0] ?? "",
        last: parts[parts.length - 1] ?? "",
        interior: parts.slice(1, -1).filter(Boolean),
    };
}
/**
 * Linear-time case-insensitive glob matcher for precompiled `*` patterns.
 * Checks prefix, suffix, then ordered interior segments without entering the
 * regex engine, avoiding polynomial backtracking on repeated wildcards.
 */
function matchesCompiledWildcard(pattern, lower) {
    let pos = 0;
    if (pattern.first) {
        if (!lower.startsWith(pattern.first)) {
            return false;
        }
        pos = pattern.first.length;
    }
    const endBound = pattern.last ? lower.length - pattern.last.length : lower.length;
    if (pattern.last && (!lower.endsWith(pattern.last) || endBound < pos)) {
        return false;
    }
    for (const part of pattern.interior) {
        const idx = lower.indexOf(part, pos);
        if (idx === -1 || idx + part.length > endBound) {
            return false;
        }
        pos = idx + part.length;
    }
    return true;
}
/** Compile agent-to-agent allow rules into reusable matching predicates. */
export function createAgentToAgentPolicy(cfg) {
    const routingA2A = cfg.tools?.agentToAgent;
    const enabled = routingA2A?.enabled === true;
    const rawAllowPatterns = Array.isArray(routingA2A?.allow) ? routingA2A.allow : [];
    const allowPatterns = rawAllowPatterns.map((pattern) => compileAgentAllowPattern(pattern));
    const hasWildcardPatterns = allowPatterns.some((pattern) => pattern.kind === "wildcard");
    const matchesAllow = (agentId) => {
        if (allowPatterns.length === 0) {
            return true;
        }
        const lowerAgentId = hasWildcardPatterns ? agentId.toLowerCase() : "";
        return allowPatterns.some((pattern) => {
            if (pattern.kind === "all") {
                return true;
            }
            if (pattern.kind === "deny") {
                return false;
            }
            if (pattern.kind === "exact") {
                return pattern.value === agentId;
            }
            return matchesCompiledWildcard(pattern, lowerAgentId);
        });
    };
    const isAllowed = (requesterAgentId, targetAgentId) => {
        if (requesterAgentId === targetAgentId) {
            return true;
        }
        if (!enabled) {
            return false;
        }
        return matchesAllow(requesterAgentId) && matchesAllow(targetAgentId);
    };
    return { enabled, matchesAllow, isAllowed };
}
function toSessionAccessResult(decision, action, targetSessionKey) {
    return decision.allowed
        ? decision
        : {
            allowed: false,
            status: "forbidden",
            error: renderSessionVisibilityDenial(decision, { action, targetSessionKey }),
        };
}
function createSessionVisibilityCheckerWithResult(params) {
    const spawnedKeys = params.spawnedKeys;
    let lookupFailureLogged = false;
    const decisionChecker = createSessionVisibilityDecisionChecker(params);
    const check = (targetSessionKey) => {
        const incognitoDenial = resolveIncognitoSessionAccessDecision(targetSessionKey);
        if (incognitoDenial) {
            return toSessionAccessResult(incognitoDenial, params.action, targetSessionKey);
        }
        if (params.action !== "list") {
            const scoped = resolveScopedSessionAccess({
                action: params.action,
                requesterSessionKey: params.requesterSessionKey,
                targetSessionKey,
            });
            if (scoped) {
                return { allowed: true, expectedSessionId: scoped.expectedSessionId };
            }
        }
        const spawnedKeySet = spawnedKeys?.ok ? spawnedKeys.value : undefined;
        const isSpawnedSession = spawnedKeySet?.has(targetSessionKey) === true;
        const result = decisionChecker.check({
            key: targetSessionKey,
            spawnedBy: isSpawnedSession ? params.requesterSessionKey : undefined,
        });
        if (!result.allowed) {
            const ownedResult = decisionChecker.check({
                key: targetSessionKey,
                spawnedBy: params.requesterSessionKey,
            });
            // Preserve denials that ownership cannot change; only ownership-dependent
            // denials should be replaced by lookup-failure guidance.
            const lookupFailed = spawnedKeys !== null &&
                !spawnedKeys.ok &&
                targetSessionKey !== params.requesterSessionKey &&
                targetSessionKey !== "current" &&
                ownedResult.allowed;
            if (lookupFailed) {
                if (!lookupFailureLogged) {
                    lookupFailureLogged = true;
                    logSessionOwnershipLookupFailure({
                        requesterSessionKey: params.requesterSessionKey,
                        failure: spawnedKeys.error,
                    });
                }
                return toSessionAccessResult(sessionOwnershipLookupDenied(spawnedKeys.error.kind), params.action, targetSessionKey);
            }
        }
        return toSessionAccessResult(result, params.action, targetSessionKey);
    };
    return { check };
}
/** Create a direct session-key visibility checker for one requester/action pair. */
function createSessionVisibilityCheckerImpl(params) {
    return createSessionVisibilityCheckerWithResult({
        ...params,
        spawnedKeys: params.spawnedKeys ? { ok: true, value: params.spawnedKeys } : null,
    });
}
/** Direct-key visibility checker plus registration for narrow host-owned grants. */
export const createSessionVisibilityChecker = Object.assign(createSessionVisibilityCheckerImpl, {
    registerScopedAccessProvider: registerScopedSessionAccessProvider,
    resolveScopedAccess: resolveScopedSessionAccess,
});
/** Create a row-aware visibility checker that can use owner/spawn metadata. */
export function createSessionVisibilityRowChecker(params) {
    const checker = createSessionVisibilityDecisionChecker(params);
    return {
        check: (row) => toSessionAccessResult(checker.check(row), params.action, row.key),
    };
}
/** Create a visibility guard, loading spawned-session ownership when direct keys need it. */
export async function createSessionVisibilityGuard(params) {
    // Listing already has row ownership metadata; direct key actions still need
    // this lookup until every caller can pass a normalized session row.
    const spawnedKeys = params.action !== "list" && (params.visibility === "tree" || params.visibility === "all")
        ? await listSpawnedSessionKeysWithResult({
            requesterSessionKey: params.requesterSessionKey,
            callGateway: params.callGateway,
        })
        : null;
    return createSessionVisibilityCheckerWithResult({ ...params, spawnedKeys });
}
