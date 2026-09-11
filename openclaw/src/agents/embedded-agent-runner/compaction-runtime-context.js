import { isDefaultAgentRuntimeId, normalizeOptionalAgentRuntimeId } from "../agent-runtime-id.js";
import { listActiveProcessSessionReferences, } from "../bash-process-references.js";
import { resolveContextWindowInfo } from "../context-window-guard.js";
import { DEFAULT_CONTEXT_TOKENS, DEFAULT_PROVIDER } from "../defaults.js";
import { splitTrailingAuthProfile } from "../model-ref-profile.js";
import { buildModelAliasIndex, inferUniqueProviderFromConfiguredModels, listModelAliasCandidates, } from "../model-selection-shared.js";
import { resolveSelectedOpenAIRuntimeProvider } from "../openai-routing.js";
import { agentRuntimeAuthPlanMatchesTarget } from "../runtime-plan/prepare-auth.js";
import { resolveCandidateThinkingLevel } from "../thinking-runtime.js";
import { readAgentModelContextTokens } from "./model-context-tokens.js";
import { normalizeContextTokenBudget } from "./utils.js";
/** Resolve the configured compaction override against the actual model/runtime candidate. */
export function resolveEmbeddedCompactionThinkingLevel(params) {
    const configuredLevel = params.config?.agents?.defaults?.compaction?.thinkingLevel;
    const requestedLevel = configuredLevel === "inherit" ? params.inheritedLevel : (configuredLevel ?? "low");
    if (!requestedLevel) {
        return "off";
    }
    // A compaction model override or fallback can change the supported level set.
    // Revalidate the immutable request for every concrete candidate instead of
    // carrying a level clamped for an earlier model into a later attempt.
    return (resolveCandidateThinkingLevel({
        cfg: params.config,
        provider: params.provider,
        modelId: params.modelId,
        level: requestedLevel,
        catalog: params.catalog,
        agentId: params.agentId,
        sessionKey: params.sessionKey,
        agentRuntime: params.agentRuntime,
    }) ?? "off");
}
/**
 * Resolve the effective compaction target from config, falling back to the
 * caller-supplied provider/model and optionally applying runtime defaults.
 */
export function resolveEmbeddedCompactionTarget(params) {
    const provider = params.provider?.trim() || params.defaultProvider;
    const model = params.modelId?.trim() || params.defaultModel;
    // A locked session's creating model owns every transcript read, including
    // summaries. Compaction-specific model overrides would cross that boundary.
    const override = params.modelSelectionLocked
        ? undefined
        : params.config?.agents?.defaults?.compaction?.model?.trim();
    const resolveTargetProviders = (targetProvider, authProfileId) => {
        if (!targetProvider) {
            return {};
        }
        const selectedHarnessRuntime = normalizeOptionalAgentRuntimeId(params.harnessRuntime);
        // Compaction follows the concrete session or prepared-plan owner. Provider
        // defaults choose new runs; they cannot move an existing transcript.
        const useNativeHarnessRuntime = selectedHarnessRuntime !== undefined &&
            selectedHarnessRuntime !== "openclaw" &&
            !isDefaultAgentRuntimeId(selectedHarnessRuntime);
        const harnessRuntime = useNativeHarnessRuntime ? selectedHarnessRuntime : "openclaw";
        const runtimeProvider = resolveSelectedOpenAIRuntimeProvider({
            provider: targetProvider,
            harnessRuntime: harnessRuntime ?? undefined,
            authProfileId,
            config: params.config,
        });
        const routedRuntimeProvider = runtimeProvider === targetProvider ? undefined : runtimeProvider;
        return {
            runtimeProvider: routedRuntimeProvider,
            contextProvider: useNativeHarnessRuntime ? routedRuntimeProvider : undefined,
            ...(useNativeHarnessRuntime ? { nativeHarnessCompaction: true } : {}),
        };
    };
    const assembleTarget = (targetProvider, targetModel) => {
        // A provider switch cannot inherit credentials selected for the session's
        // original provider; all target paths share that boundary.
        const authProfileId = targetProvider !== provider ? undefined : (params.authProfileId ?? undefined);
        return {
            provider: targetProvider,
            ...resolveTargetProviders(targetProvider, authProfileId),
            model: targetModel,
            authProfileId,
        };
    };
    if (!override) {
        return assembleTarget(provider, model);
    }
    const slashIdx = override.indexOf("/");
    if (slashIdx > 0) {
        const overrideProvider = override.slice(0, slashIdx).trim();
        const overrideModel = override.slice(slashIdx + 1).trim() || params.defaultModel;
        return assembleTarget(overrideProvider, overrideModel);
    }
    const config = params.config ?? {};
    const currentProvider = provider?.trim();
    if (currentProvider &&
        hasBareConfiguredModelForProvider({
            cfg: config,
            provider: currentProvider,
            model: override,
        })) {
        return assembleTarget(currentProvider, override);
    }
    const inferredLiteralProvider = inferUniqueProviderFromConfiguredModels({
        cfg: config,
        model: override,
        allowManifestNormalization: false,
    });
    if (inferredLiteralProvider) {
        return assembleTarget(inferredLiteralProvider, override);
    }
    const defaultProvider = provider || DEFAULT_PROVIDER;
    const aliasKey = normalizeCompactionConfigKey(splitTrailingAuthProfile(override).model);
    // Unrelated aliases must not cold-load provider runtime for a literal override.
    const alias = listModelAliasCandidates(config).some(({ alias: candidate }) => normalizeCompactionConfigKey(candidate) === aliasKey)
        ? buildModelAliasIndex({ cfg: config, defaultProvider }).byAlias.get(aliasKey)
        : undefined;
    if (alias) {
        return assembleTarget(alias.ref.provider, alias.ref.model);
    }
    return assembleTarget(provider, override);
}
function normalizeCompactionConfigKey(value) {
    return value.trim().toLowerCase();
}
function hasBareConfiguredModelForProvider(params) {
    const providerKey = normalizeCompactionConfigKey(params.provider);
    const modelKey = normalizeCompactionConfigKey(params.model);
    if (!providerKey || !modelKey || params.model.includes("/")) {
        return false;
    }
    for (const rawRef of Object.keys(params.cfg.agents?.defaults?.models ?? {})) {
        const slashIdx = rawRef.indexOf("/");
        if (slashIdx <= 0 || rawRef.endsWith("/*")) {
            continue;
        }
        const rawProvider = rawRef.slice(0, slashIdx);
        const rawModel = rawRef.slice(slashIdx + 1);
        if (normalizeCompactionConfigKey(rawProvider) === providerKey &&
            normalizeCompactionConfigKey(rawModel) === modelKey) {
            return true;
        }
    }
    const configuredProvider = Object.entries(params.cfg.models?.providers ?? {}).find(([key]) => {
        return normalizeCompactionConfigKey(key) === providerKey;
    })?.[1];
    return (configuredProvider?.models ?? []).some((entry) => {
        return normalizeCompactionConfigKey(entry?.id ?? "") === modelKey;
    });
}
/** Resolves the concrete harness already bound to this exact compaction target. */
export function resolveCompactionHarnessRuntime(params) {
    const boundHarnessRuntime = normalizeOptionalAgentRuntimeId(params.boundHarnessRuntime);
    if (boundHarnessRuntime) {
        return boundHarnessRuntime;
    }
    const preparedRuntimePlan = params.preparedRuntimePlan;
    if (preparedRuntimePlan &&
        agentRuntimeAuthPlanMatchesTarget(preparedRuntimePlan.auth, {
            provider: params.provider,
            modelId: params.modelId,
        })) {
        const preparedHarnessRuntime = normalizeOptionalAgentRuntimeId(preparedRuntimePlan.resolvedRef.harnessId);
        if (preparedHarnessRuntime) {
            return preparedHarnessRuntime;
        }
    }
    return normalizeOptionalAgentRuntimeId(params.configuredHarnessRuntime);
}
/** Resolves the shared policy, target, and harness ownership for either compaction entry point. */
export function resolveCompactionContextTokenBudget(params) {
    // Caller budgets stay bounded by the selected model ceiling.
    const resolvedBudget = normalizeContextTokenBudget(resolveContextWindowInfo({
        cfg: params.config,
        provider: params.provider,
        modelId: params.modelId,
        modelContextTokens: readAgentModelContextTokens(params.model),
        modelContextWindow: params.model?.contextWindow,
        defaultTokens: DEFAULT_CONTEXT_TOKENS,
    }).tokens) ?? DEFAULT_CONTEXT_TOKENS;
    return Math.min(normalizeContextTokenBudget(params.requestedTokenBudget) ??
        normalizeContextTokenBudget(params.fallbackTokenBudget) ??
        resolvedBudget, resolvedBudget);
}
export function buildEmbeddedCompactionRuntimeContext(params) {
    const resolved = resolveEmbeddedCompactionTarget({
        config: params.config,
        provider: params.provider,
        modelId: params.modelId,
        authProfileId: params.authProfileId,
        harnessRuntime: params.harnessRuntime,
        modelSelectionLocked: params.modelSelectionLocked,
    });
    const agentHarnessId = params.harnessRuntime?.trim() || undefined;
    const runtimeAuthPlan = params.runtimeAuthPlan &&
        resolved.provider &&
        resolved.model &&
        agentRuntimeAuthPlanMatchesTarget(params.runtimeAuthPlan, {
            provider: resolved.provider,
            modelId: resolved.model,
        })
        ? params.runtimeAuthPlan
        : undefined;
    const processScopeKey = params.sessionKey?.trim();
    const activeProcessSessions = params.activeProcessSessions ??
        listActiveProcessSessionReferences({
            scopeKey: processScopeKey,
        });
    return {
        sessionKey: params.sessionKey ?? undefined,
        messageChannel: params.messageChannel ?? undefined,
        messageProvider: params.messageProvider ?? undefined,
        clientCaps: params.clientCaps,
        chatType: params.chatType ?? undefined,
        agentAccountId: params.agentAccountId ?? undefined,
        conversationRoutePeerId: params.conversationRoutePeerId,
        currentChannelId: params.currentChannelId ?? undefined,
        currentThreadTs: params.currentThreadTs ?? undefined,
        currentMessageId: params.currentMessageId ?? undefined,
        authProfileId: resolved.authProfileId,
        authProfileIdSource: params.authProfileIdSource,
        runtimeAuthPlan,
        agentHarnessId,
        modelSelectionLocked: params.modelSelectionLocked,
        workspaceDir: params.workspaceDir,
        cwd: params.cwd ?? undefined,
        permissionMode: params.permissionMode,
        sessionRoot: params.sessionRoot,
        agentDir: params.agentDir,
        config: params.config,
        toolOverrides: params.toolOverrides,
        toolsAllow: params.toolsAllow,
        skillsSnapshot: params.skillsSnapshot,
        senderIsOwner: params.senderIsOwner,
        senderId: params.senderId ?? undefined,
        provider: resolved.provider,
        runtimeProvider: resolved.runtimeProvider,
        model: resolved.model,
        modelFallbacksOverride: params.modelFallbacksOverride,
        thinkLevel: params.thinkLevel,
        reasoningLevel: params.reasoningLevel,
        execOverrides: params.execOverrides,
        bashElevated: params.bashElevated,
        extraSystemPrompt: params.extraSystemPrompt,
        sourceReplyDeliveryMode: params.sourceReplyDeliveryMode,
        ownerNumbers: params.ownerNumbers,
        ...(activeProcessSessions.length > 0 ? { activeProcessSessions } : {}),
    };
}
