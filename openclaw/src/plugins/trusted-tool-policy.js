// Resolves trusted tool policy for plugins from runtime config.
import { getRuntimeConfig } from "../config/config.js";
import { isPlainObject } from "../utils.js";
import { getPluginSessionExtensionStateSync } from "./host-hook-state.js";
import { getActivePluginRegistry } from "./runtime.js";
import { createPluginToolMatcherScope, normalizePluginToolMatcher, pluginToolMatcherCoversTool, } from "./tool-hook-matcher.js";
/** True when the supplied or active plugin registry has trusted tool policies. */
export function hasTrustedToolPolicies(registry = getActivePluginRegistry()) {
    return copyTrustedPolicyRegistrations(registry).length > 0;
}
function unreadableTrustedPolicyRegistration() {
    return {
        pluginId: "unknown-plugin",
        source: "runtime",
        get policy() {
            throw new Error("trusted policy registration is unreadable");
        },
    };
}
function copyTrustedPolicyRegistrations(registry) {
    let policies;
    try {
        policies = registry?.trustedToolPolicies;
    }
    catch {
        return [unreadableTrustedPolicyRegistration()];
    }
    if (!policies) {
        return [];
    }
    try {
        if (!Array.isArray(policies)) {
            return [unreadableTrustedPolicyRegistration()];
        }
        return policies.map((policy) => policy);
    }
    catch {
        return [unreadableTrustedPolicyRegistration()];
    }
}
function readTrustedPolicyPluginId(registration) {
    try {
        const pluginId = registration.pluginId;
        return typeof pluginId === "string" && pluginId.trim() ? pluginId.trim() : undefined;
    }
    catch {
        return undefined;
    }
}
function trustedPolicyDiagnosticPluginId(registration) {
    return readTrustedPolicyPluginId(registration) ?? "unknown-plugin";
}
function readTrustedPolicyPluginName(registration) {
    try {
        const pluginName = registration.pluginName;
        return typeof pluginName === "string" && pluginName.trim() ? pluginName.trim() : undefined;
    }
    catch {
        return undefined;
    }
}
function readTrustedPolicy(registration) {
    try {
        const policy = registration.policy;
        return policy && typeof policy.evaluate === "function" ? { ok: true, policy } : { ok: false };
    }
    catch {
        return { ok: false };
    }
}
function readTrustedPolicyMatcher(policy) {
    try {
        return { ok: true, matcher: normalizePluginToolMatcher(policy.matcher) };
    }
    catch {
        return { ok: false };
    }
}
export function getTrustedToolPolicyMatcherScope(registry = getActivePluginRegistry()) {
    return createPluginToolMatcherScope(copyTrustedPolicyRegistrations(registry).map((registration) => {
        const policy = readTrustedPolicy(registration);
        if (!policy.ok) {
            return undefined;
        }
        const matcher = readTrustedPolicyMatcher(policy.policy);
        // Relay every tool so malformed trusted policy state reaches the fail-closed runtime check.
        return matcher.ok ? matcher.matcher : undefined;
    }));
}
function readTrustedPolicyId(registration) {
    const fallback = trustedPolicyDiagnosticPluginId(registration);
    const policy = readTrustedPolicy(registration);
    if (!policy.ok) {
        return fallback;
    }
    try {
        const id = policy.policy.id;
        return typeof id === "string" && id.trim() ? id.trim() : fallback;
    }
    catch {
        return fallback;
    }
}
function trustedPolicyDefaultBlockReason(registration) {
    return `blocked by ${readTrustedPolicyId(registration)}`;
}
function trustedPolicyFailureResult(registration, detail) {
    return {
        block: true,
        blockReason: `${trustedPolicyDefaultBlockReason(registration)}: ${detail}`,
    };
}
/** Lists trusted tool policies for status and diagnostics. */
export function getTrustedToolPolicyDiagnosticEntries(registry = getActivePluginRegistry()) {
    return copyTrustedPolicyRegistrations(registry).map((registration) => {
        const entry = {
            id: readTrustedPolicyId(registration),
            pluginId: trustedPolicyDiagnosticPluginId(registration),
        };
        const pluginName = readTrustedPolicyPluginName(registration);
        if (pluginName) {
            entry.pluginName = pluginName;
        }
        return entry;
    });
}
function normalizeDerivedEventFields(value) {
    return Array.isArray(value?.derivedPaths)
        ? { derivedPaths: Object.freeze([...value.derivedPaths]) }
        : {};
}
function normalizeToolIdentity(value) {
    return {
        ...(value?.toolKind && { toolKind: value.toolKind }),
        ...(value?.toolInputKind && { toolInputKind: value.toolInputKind }),
    };
}
/** Runs trusted tool policies before a tool call and returns the first terminal decision. */
export async function runTrustedToolPolicies(event, ctx, options) {
    const policies = copyTrustedPolicyRegistrations(options?.registry ?? getActivePluginRegistry());
    let adjustedParams = event.params;
    let hasAdjustedParams = false;
    let approval;
    const sessionExtensionStateCache = new Map();
    let resolvedSessionConfig = options?.config;
    let didResolveSessionConfig = Boolean(options?.config);
    const resolveSessionConfig = () => {
        if (!didResolveSessionConfig) {
            didResolveSessionConfig = true;
            try {
                resolvedSessionConfig = getRuntimeConfig();
            }
            catch {
                resolvedSessionConfig = undefined;
            }
        }
        return resolvedSessionConfig;
    };
    const { derivedPaths, toolKind, toolInputKind, ...eventWithoutDerivedPaths } = event;
    const { toolKind: ctxToolKind, toolInputKind: ctxToolInputKind, ...ctxWithoutToolIdentity } = ctx;
    let currentDerivedEvent = normalizeDerivedEventFields({ derivedPaths });
    let currentEventToolIdentity = normalizeToolIdentity({ toolKind, toolInputKind });
    let currentContextToolIdentity = normalizeToolIdentity({
        toolKind: ctxToolKind,
        toolInputKind: ctxToolInputKind,
    });
    const buildEvent = () => {
        return {
            ...eventWithoutDerivedPaths,
            params: adjustedParams,
            ...currentEventToolIdentity,
            ...currentDerivedEvent,
        };
    };
    for (const registration of policies) {
        const pluginId = readTrustedPolicyPluginId(registration);
        if (!pluginId) {
            return trustedPolicyFailureResult(registration, "policy owner is unreadable");
        }
        const policyCtx = {
            ...ctxWithoutToolIdentity,
            ...currentContextToolIdentity,
            // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Plugin callers type JSON reads by namespace.
            getSessionExtension: (namespace) => {
                const normalizedNamespace = namespace.trim();
                const cacheKey = pluginId;
                if (!sessionExtensionStateCache.has(cacheKey)) {
                    const config = ctx.sessionKey ? resolveSessionConfig() : undefined;
                    sessionExtensionStateCache.set(cacheKey, config
                        ? getPluginSessionExtensionStateSync({
                            cfg: config,
                            pluginId,
                            sessionKey: ctx.sessionKey,
                        })
                        : undefined);
                }
                const pluginState = sessionExtensionStateCache.get(cacheKey);
                if (!normalizedNamespace || !pluginState) {
                    return undefined;
                }
                return pluginState[normalizedNamespace];
            },
        };
        const policy = readTrustedPolicy(registration);
        if (!policy.ok) {
            return trustedPolicyFailureResult(registration, "policy is unreadable");
        }
        const matcher = readTrustedPolicyMatcher(policy.policy);
        if (!matcher.ok) {
            return trustedPolicyFailureResult(registration, "policy matcher is unreadable");
        }
        if (!pluginToolMatcherCoversTool(matcher.matcher, event.toolName)) {
            continue;
        }
        let decision;
        try {
            decision = await policy.policy.evaluate(buildEvent(), policyCtx);
        }
        catch {
            return trustedPolicyFailureResult(registration, "policy evaluation failed");
        }
        if (!decision) {
            continue;
        }
        try {
            // Policies run in order; block decisions are terminal, mutations feed later policies.
            if ("allow" in decision && decision.allow === false) {
                return {
                    block: true,
                    blockReason: decision.reason ?? trustedPolicyDefaultBlockReason(registration),
                };
            }
            // `block: true` is terminal; normalize a missing blockReason to a deterministic
            // reason so downstream diagnostics match the `{ allow: false }` path above.
            if ("block" in decision && decision.block === true) {
                return {
                    ...decision,
                    blockReason: decision.blockReason ?? trustedPolicyDefaultBlockReason(registration),
                };
            }
            // `block: false` is a no-op (matches the regular `before_tool_call` hook
            // pipeline) — it does NOT short-circuit the policy chain. Params and
            // approvals are remembered so later trusted policies can still inspect or
            // block the final call.
            if ("params" in decision && isPlainObject(decision.params)) {
                const normalized = options?.normalizeEvent?.({
                    ...eventWithoutDerivedPaths,
                    params: decision.params,
                    ...currentEventToolIdentity,
                    ...currentDerivedEvent,
                }, policyCtx);
                adjustedParams = normalized?.params ?? decision.params;
                if (normalized?.event) {
                    currentEventToolIdentity = normalizeToolIdentity(normalized.event);
                }
                if (normalized?.ctx) {
                    currentContextToolIdentity = normalizeToolIdentity(normalized.ctx);
                }
                else if (normalized?.event) {
                    currentContextToolIdentity = normalizeToolIdentity(normalized.event);
                }
                hasAdjustedParams = true;
                currentDerivedEvent = normalizeDerivedEventFields(await options?.deriveEvent?.(adjustedParams));
            }
            if ("requireApproval" in decision && decision.requireApproval && !approval) {
                approval = decision.requireApproval;
            }
        }
        catch {
            ctx.abortSignal?.throwIfAborted();
            return trustedPolicyFailureResult(registration, "policy decision is unreadable");
        }
    }
    if (!hasAdjustedParams && !approval) {
        return undefined;
    }
    return {
        ...(hasAdjustedParams ? { params: adjustedParams } : {}),
        ...(approval ? { requireApproval: approval } : {}),
    };
}
