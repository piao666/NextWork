/** Higher-level agent scope helpers for model selection, fallbacks, skills, and workspaces. */
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, resolvePrimaryStringValue, } from "@openclaw/normalization-core/string-coerce";
import { resolveAgentModelFallbackValues } from "../config/model-input.js";
import { resolveSessionAuthProfileOverrideSource } from "../config/sessions/auth-profile-override-provenance.js";
import { hasSessionAutoModelFallbackProvenance } from "../config/sessions/model-override-provenance.js";
import { resolvePersistedSessionStoreOwnerForKey } from "../config/sessions/session-store-owner.js";
import { isPathInside } from "../infra/path-guards.js";
import { isSubagentSessionKey, normalizeAgentId, parseAgentSessionKey, resolveAgentIdFromSessionKey, } from "../routing/session-key.js";
import { resolveEffectiveAgentSkillFilter } from "../skills/discovery/agent-filter.js";
import { AgentSelectionRequiredError, hasAgentRosterProperty, listAgentIds, resolveMutableAgentEntry, resolveAgentConfig, resolveAgentWorkspaceDir, resolveDefaultAgentId, tryResolveLegacyCompatibilityAgentId, } from "./agent-scope-config.js";
import { resolveCanonicalWorkspacePath } from "./workspace-state-identity.js";
export { hasSessionAutoModelFallbackProvenance } from "../config/sessions/model-override-provenance.js";
export { listAgentEntries, listAgentEntriesWithSource, listAgentIds, resolveConfiguredAgentId, resolveMutableAgentEntry, toAgentEntriesRecord, resolveAgentConfig, resolveAgentContextLimits, resolveAgentDir, resolveDefaultAgentDir, resolveAgentWorkspaceDir, resolveAgentWorkspaceProvisioning, tryResolveConfiguredAgentWorkspaceDir, resolveDefaultAgentId, resolveAmbientOwnerAgentId, resolveSoleAgentId, tryResolveAmbientOwnerAgentId, tryResolveLegacyCompatibilityAgentId, tryResolveSoleAgentId, tryResolveDefaultAgentId, AgentSelectionRequiredError, } from "./agent-scope-config.js";
const AUTO_FALLBACK_PRIMARY_PROBE_INTERVAL_MS = 5 * 60 * 1000;
const AUTO_FALLBACK_PRIMARY_PROBE_MAX_KEYS = 4096;
const autoFallbackPrimaryProbeState = new Map();
function autoFallbackPrimaryProbeStateKey(params) {
    return [
        normalizeOptionalString(params.sessionKey) ?? "",
        `${params.primaryProvider}/${params.primaryModel}`,
    ].join("\0");
}
function pruneAutoFallbackPrimaryProbeState(params) {
    const maxKeys = Math.max(1, Math.trunc(params.maxKeys ?? AUTO_FALLBACK_PRIMARY_PROBE_MAX_KEYS));
    const staleBefore = params.now - params.minIntervalMs;
    for (const [key, lastProbeAt] of params.state) {
        if (!Number.isFinite(lastProbeAt) || lastProbeAt < staleBefore) {
            params.state.delete(key);
        }
    }
    if (params.state.size <= maxKeys) {
        return;
    }
    const removeCount = params.state.size - maxKeys;
    let removed = 0;
    for (const key of params.state.keys()) {
        params.state.delete(key);
        removed += 1;
        if (removed >= removeCount) {
            break;
        }
    }
}
/** Detects old auto-fallback session entries that lack primary-origin metadata. */
export function hasLegacyAutoFallbackWithoutOrigin(entry) {
    return (entry?.modelOverrideSource === "auto" &&
        (!normalizeOptionalString(entry.modelOverrideFallbackOriginProvider) ||
            !normalizeOptionalString(entry.modelOverrideFallbackOriginModel)));
}
export function resolveAutoFallbackPrimaryProbe(params) {
    const entry = params.entry;
    if (!entry) {
        return undefined;
    }
    const recoveredAutoFallbackOverride = entry.modelOverrideSource === undefined && hasSessionAutoModelFallbackProvenance(entry);
    if (entry.modelOverrideSource !== "auto" && !recoveredAutoFallbackOverride) {
        return undefined;
    }
    const originProvider = normalizeOptionalString(entry.modelOverrideFallbackOriginProvider);
    const originModel = normalizeOptionalString(entry.modelOverrideFallbackOriginModel);
    const overrideProvider = normalizeOptionalString(entry.providerOverride);
    const overrideModel = normalizeOptionalString(entry.modelOverride);
    const primaryProvider = normalizeOptionalString(params.primaryProvider);
    const primaryModel = normalizeOptionalString(params.primaryModel);
    if (!originProvider || !originModel || !overrideProvider || !overrideModel) {
        return undefined;
    }
    if (!primaryProvider || !primaryModel) {
        return undefined;
    }
    if (originProvider !== primaryProvider || originModel !== primaryModel) {
        return undefined;
    }
    if (overrideProvider === originProvider && overrideModel === originModel) {
        return undefined;
    }
    const now = params.now ?? Date.now();
    const minIntervalMs = params.minIntervalMs ?? AUTO_FALLBACK_PRIMARY_PROBE_INTERVAL_MS;
    const state = params.probeState ?? autoFallbackPrimaryProbeState;
    pruneAutoFallbackPrimaryProbeState({
        state,
        now,
        minIntervalMs,
        maxKeys: params.maxTrackedProbeKeys,
    });
    const key = autoFallbackPrimaryProbeStateKey({
        sessionKey: params.sessionKey,
        primaryProvider: originProvider,
        primaryModel: originModel,
    });
    const lastProbeAt = state.get(key);
    if (typeof lastProbeAt === "number" &&
        Number.isFinite(lastProbeAt) &&
        now - lastProbeAt < minIntervalMs) {
        return undefined;
    }
    const fallbackAuthProfileId = normalizeOptionalString(entry.authProfileOverride);
    const fallbackAuthProfileIdSource = resolveSessionAuthProfileOverrideSource(entry);
    return {
        provider: originProvider,
        model: originModel,
        fallbackProvider: overrideProvider,
        fallbackModel: overrideModel,
        ...(fallbackAuthProfileId
            ? {
                fallbackAuthProfileId,
                ...(fallbackAuthProfileIdSource ? { fallbackAuthProfileIdSource } : {}),
            }
            : {}),
    };
}
export function markAutoFallbackPrimaryProbe(params) {
    const now = params.now ?? Date.now();
    const minIntervalMs = params.minIntervalMs ?? AUTO_FALLBACK_PRIMARY_PROBE_INTERVAL_MS;
    const state = params.probeState ?? autoFallbackPrimaryProbeState;
    pruneAutoFallbackPrimaryProbeState({
        state,
        now,
        minIntervalMs,
        maxKeys: params.maxTrackedProbeKeys,
    });
    const key = autoFallbackPrimaryProbeStateKey({
        sessionKey: params.sessionKey,
        primaryProvider: params.probe.provider,
        primaryModel: params.probe.model,
    });
    state.set(key, now);
    pruneAutoFallbackPrimaryProbeState({
        state,
        now,
        minIntervalMs,
        maxKeys: params.maxTrackedProbeKeys,
    });
}
export function entryMatchesAutoFallbackPrimaryProbe(entry, probe) {
    if (!entry) {
        return false;
    }
    const recoveredAutoFallbackOverride = entry.modelOverrideSource === undefined && hasSessionAutoModelFallbackProvenance(entry);
    if (entry.modelOverrideSource !== "auto" && !recoveredAutoFallbackOverride) {
        return false;
    }
    return (normalizeOptionalString(entry.providerOverride) === probe.fallbackProvider &&
        normalizeOptionalString(entry.modelOverride) === probe.fallbackModel &&
        normalizeOptionalString(entry.modelOverrideFallbackOriginProvider) === probe.provider &&
        normalizeOptionalString(entry.modelOverrideFallbackOriginModel) === probe.model);
}
export function clearAutoFallbackPrimaryProbeSelection(entry, now = Date.now()) {
    delete entry.providerOverride;
    delete entry.modelOverride;
    delete entry.modelOverrideSource;
    delete entry.modelOverrideRouteResolution;
    delete entry.modelOverrideFallbackOriginProvider;
    delete entry.modelOverrideFallbackOriginModel;
    if (resolveSessionAuthProfileOverrideSource(entry) === "auto") {
        delete entry.authProfileOverride;
        delete entry.authProfileOverrideSource;
        delete entry.authProfileOverrideCompactionCount;
    }
    delete entry.fallbackNotice;
    entry.updatedAt = now;
}
export { resolveAgentIdFromSessionKey };
export function resolveSessionAgentIdsStrict(params) {
    const explicitAgentIdRaw = normalizeLowercaseStringOrEmpty(params.agentId);
    const explicitAgentId = explicitAgentIdRaw ? normalizeAgentId(explicitAgentIdRaw) : null;
    const fallbackAgentIdRaw = normalizeLowercaseStringOrEmpty(params.fallbackAgentId);
    const fallbackAgentId = fallbackAgentIdRaw ? normalizeAgentId(fallbackAgentIdRaw) : null;
    const sessionKey = params.sessionKey?.trim();
    const normalizedSessionKey = sessionKey ? normalizeLowercaseStringOrEmpty(sessionKey) : undefined;
    const parsed = normalizedSessionKey ? parseAgentSessionKey(normalizedSessionKey) : null;
    const sessionKeyAgentId = parsed?.agentId ? normalizeAgentId(parsed.agentId) : null;
    const cfg = params.config ?? {};
    const persistedStoreOwner = resolvePersistedSessionStoreOwnerForKey(cfg, sessionKey);
    if (sessionKeyAgentId && explicitAgentId && explicitAgentId !== sessionKeyAgentId) {
        throw new AgentSelectionRequiredError(listAgentIds(cfg), {
            surface: "session agent resolution",
            hint: `The agent-scoped session key belongs to "${sessionKeyAgentId}", not "${explicitAgentId}".`,
        });
    }
    const requestedUnscopedAgentId = explicitAgentId ?? fallbackAgentId;
    if (!sessionKeyAgentId && persistedStoreOwner.kind === "retired") {
        throw new AgentSelectionRequiredError(listAgentIds(cfg), {
            surface: "session agent resolution",
            hint: `The shared fixed-store row belongs to retired agent "${persistedStoreOwner.agentId}".`,
        });
    }
    if (!sessionKeyAgentId &&
        persistedStoreOwner.kind === "configured" &&
        requestedUnscopedAgentId &&
        requestedUnscopedAgentId !== persistedStoreOwner.agentId) {
        throw new AgentSelectionRequiredError(listAgentIds(cfg), {
            surface: "session agent resolution",
            hint: `The shared fixed-store row belongs to "${persistedStoreOwner.agentId}", not "${requestedUnscopedAgentId}".`,
        });
    }
    const compatibilityAgentId = tryResolveLegacyCompatibilityAgentId(cfg);
    const sessionAgentId = sessionKeyAgentId ??
        (persistedStoreOwner.kind === "configured" ? persistedStoreOwner.agentId : undefined) ??
        requestedUnscopedAgentId ??
        compatibilityAgentId ??
        resolveDefaultAgentId(cfg, {
            surface: "session agent resolution",
            hint: "Pass an agentId, an agent-scoped session key, or a prepared fallbackAgentId.",
        });
    const defaultAgentId = compatibilityAgentId ?? sessionAgentId;
    return { defaultAgentId, sessionAgentId };
}
export const resolveSessionAgentIds = resolveSessionAgentIdsStrict;
export function resolveSessionAgentIdStrict(params) {
    return resolveSessionAgentIdsStrict(params).sessionAgentId;
}
export const resolveSessionAgentId = resolveSessionAgentIdStrict;
export function resolveAgentExecutionContract(cfg, agentId) {
    const defaultContract = cfg?.agents?.defaults?.embeddedAgent?.executionContract;
    if (!cfg || !agentId) {
        return defaultContract;
    }
    const agentConfig = resolveAgentConfig(cfg, agentId);
    const agentContract = agentConfig?.embeddedAgent?.executionContract;
    return agentContract ?? defaultContract;
}
export function resolveAgentSkillsFilter(cfg, agentId) {
    return resolveEffectiveAgentSkillFilter(cfg, agentId);
}
export function resolveAgentExplicitModelPrimary(cfg, agentId) {
    const raw = resolveAgentConfig(cfg, agentId)?.model;
    return resolvePrimaryStringValue(raw);
}
export function resolveAgentEffectiveModelPrimary(cfg, agentId) {
    return (resolveAgentExplicitModelPrimary(cfg, agentId) ??
        resolvePrimaryStringValue(cfg.agents?.defaults?.model));
}
function updateAgentModelPrimary(existing, primary) {
    if (existing && typeof existing === "object" && !Array.isArray(existing)) {
        return { ...existing, primary };
    }
    return primary;
}
export function setAgentEffectiveModelPrimary(cfg, agentId, primary, options = {}) {
    const id = normalizeAgentId(agentId);
    const target = options.target ?? (options.forceAgent ? "agent" : undefined);
    // An explicit agent target pins the write even without an existing model,
    // so a per-agent override never rewrites the shared default route.
    if (target !== "defaults" && (target === "agent" || resolveAgentExplicitModelPrimary(cfg, id))) {
        const entry = resolveMutableAgentEntry(cfg, id);
        if (entry) {
            entry.model = updateAgentModelPrimary(entry.model, primary);
            return "agent";
        }
        if (target === "agent") {
            if (!hasAgentRosterProperty(cfg) && listAgentIds(cfg).includes(id)) {
                cfg.agents ??= {};
                cfg.agents.entries = { [id]: { model: updateAgentModelPrimary(undefined, primary) } };
                return "agent";
            }
            throw new Error(`Could not resolve configured agent "${id}".`);
        }
    }
    cfg.agents ??= {};
    cfg.agents.defaults ??= {};
    cfg.agents.defaults.model = updateAgentModelPrimary(cfg.agents.defaults.model, primary);
    return "defaults";
}
export function resolveAgentModelFallbacksOverride(cfg, agentId) {
    return resolveSelectedModelFallbacksOverride(resolveAgentConfig(cfg, agentId)?.model);
}
function resolveSelectedModelFallbacksOverride(raw) {
    if (!raw) {
        return undefined;
    }
    if (typeof raw === "string") {
        return resolvePrimaryStringValue(raw) ? [] : undefined;
    }
    // Important: treat an explicitly provided empty array as an override to disable global fallbacks.
    if (!Object.hasOwn(raw, "fallbacks")) {
        return Object.hasOwn(raw, "primary") && resolvePrimaryStringValue(raw) ? [] : undefined;
    }
    return Array.isArray(raw.fallbacks) ? raw.fallbacks : undefined;
}
function resolveFirstModelFallbacksOverride(candidates) {
    for (const candidate of candidates) {
        const fallbackOverride = resolveSelectedModelFallbacksOverride(candidate);
        if (fallbackOverride !== undefined) {
            return fallbackOverride;
        }
    }
    return undefined;
}
export function resolveSubagentModelConfigSelectionResult(params) {
    const agentConfig = params.agentConfigOverride ??
        (params.agentId ? resolveAgentConfig(params.cfg, params.agentId) : undefined);
    // Keep cron and fallback routing aligned with native spawn: per-agent subagent,
    // then the global subagent default, then agent-primary inheritance.
    const candidates = [
        ...(agentConfig?.subagents?.model
            ? [{ raw: agentConfig.subagents.model, source: "subagent" }]
            : []),
        ...(params.cfg.agents?.defaults?.subagents?.model
            ? [
                {
                    raw: params.cfg.agents.defaults.subagents.model,
                    source: "default-subagent",
                },
            ]
            : []),
        ...(agentConfig?.model ? [{ raw: agentConfig.model, source: "agent" }] : []),
    ];
    return candidates.find((candidate) => resolvePrimaryStringValue(candidate.raw));
}
export function resolveSubagentModelFallbacksOverride(cfg, agentId) {
    const agentConfig = resolveAgentConfig(cfg, agentId);
    const subagentFallbacks = resolveSelectedModelFallbacksOverride(agentConfig?.subagents?.model);
    if (subagentFallbacks !== undefined) {
        return subagentFallbacks;
    }
    const selection = resolveSubagentModelConfigSelectionResult({ cfg, agentId });
    if (selection?.source === "agent") {
        return resolveSelectedModelFallbacksOverride(agentConfig?.model);
    }
    if (selection?.source === "default-subagent") {
        return resolveSelectedModelFallbacksOverride(cfg.agents?.defaults?.subagents?.model);
    }
    return undefined;
}
export function resolveSubagentSpawnModelFallbacksOverride(cfg, agentId) {
    const agentConfig = resolveAgentConfig(cfg, agentId);
    return resolveFirstModelFallbacksOverride([
        agentConfig?.subagents?.model,
        cfg.agents?.defaults?.subagents?.model,
        agentConfig?.model,
    ]);
}
export function resolveRunModelFallbacksOverride(params) {
    if (!params.cfg) {
        return undefined;
    }
    const explicitAgentId = normalizeOptionalString(params.agentId);
    const agentId = explicitAgentId
        ? normalizeAgentId(explicitAgentId)
        : listAgentIds(params.cfg).length > 0
            ? resolveSessionAgentIds({
                config: params.cfg,
                sessionKey: params.sessionKey ?? undefined,
            }).sessionAgentId
            : undefined;
    return agentId ? resolveAgentModelFallbacksOverride(params.cfg, agentId) : undefined;
}
export function hasConfiguredModelFallbacks(params) {
    const fallbacksOverride = resolveRunModelFallbacksOverride(params);
    const defaultFallbacks = resolveAgentModelFallbackValues(params.cfg?.agents?.defaults?.model);
    return (fallbacksOverride ?? defaultFallbacks).length > 0;
}
export function resolveEffectiveModelFallbacks(params) {
    const agentFallbacksOverride = resolveAgentModelFallbacksOverride(params.cfg, params.agentId);
    if (!params.hasSessionModelOverride) {
        return agentFallbacksOverride;
    }
    const canUseConfiguredFallbacks = params.modelOverrideSource === "auto" ||
        (params.modelOverrideSource === undefined && params.hasAutoFallbackProvenance === true);
    if (!canUseConfiguredFallbacks) {
        return [];
    }
    const subagentFallbacksOverride = isSubagentSessionKey(params.sessionKey)
        ? resolveSubagentSpawnModelFallbacksOverride(params.cfg, params.agentId)
        : undefined;
    if (subagentFallbacksOverride !== undefined) {
        return subagentFallbacksOverride;
    }
    const defaultFallbacks = resolveAgentModelFallbackValues(params.cfg.agents?.defaults?.model);
    return agentFallbacksOverride ?? defaultFallbacks;
}
export function resolveAgentIdByWorkspacePath(cfg, workspacePath) {
    const normalizedWorkspacePath = resolveCanonicalWorkspacePath(workspacePath.replaceAll("\0", ""));
    let matchedAgentId;
    let matchedWorkspaceLength = -1;
    for (const id of listAgentIds(cfg)) {
        const workspaceDir = resolveCanonicalWorkspacePath(resolveAgentWorkspaceDir(cfg, id));
        if (!isPathInside(workspaceDir, normalizedWorkspacePath)) {
            continue;
        }
        if (workspaceDir.length > matchedWorkspaceLength) {
            matchedAgentId = id;
            matchedWorkspaceLength = workspaceDir.length;
        }
    }
    return matchedAgentId;
}
