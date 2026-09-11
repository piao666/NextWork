import { resolveAgentIdentity } from "../../agents/identity.js";
import { deriveContextPromptTokens } from "../../agents/usage.js";
import { pruneMapToMaxSize } from "../../infra/map-size.js";
import { estimateUsageCost, resolveModelCostConfig } from "../../utils/usage-format.js";
const TTL_MS = 5 * 60000;
const MAX_REPLY_USAGE_STATE_ENTRIES = 1024;
const store = new Map();
export function buildReplyUsageState(params) {
    const resolvedProvider = params.fallbackExhausted ? undefined : params.winnerProvider;
    const resolvedModel = params.fallbackExhausted ? undefined : params.winnerModel;
    const hasBillableUsageBuckets = params.usage &&
        (params.usage.input !== undefined ||
            params.usage.output !== undefined ||
            params.usage.cacheRead !== undefined ||
            params.usage.cacheWrite !== undefined);
    return {
        provider: params.provider,
        model: params.model,
        resolvedRef: resolvedProvider && resolvedModel ? `${resolvedProvider}/${resolvedModel}` : undefined,
        reasoningEffort: params.reasoningEffort,
        fastMode: params.fastMode,
        fallbackUsed: params.fallbackUsed,
        agentId: params.agentId,
        sessionId: params.sessionId,
        chatType: params.chatType,
        authMode: params.authMode,
        overrideSource: params.overrideSource,
        requested: params.requestedProvider && params.requestedModel
            ? `${params.requestedProvider}/${params.requestedModel}`
            : undefined,
        turnUsd: hasBillableUsageBuckets
            ? estimateUsageCost({
                usage: params.usage,
                cost: resolveModelCostConfig({
                    provider: params.provider,
                    model: params.model,
                    config: params.config,
                    agentDir: params.agentDir,
                }),
            })
            : undefined,
        durationMs: params.durationMs,
        identity: resolveAgentIdentity(params.config, params.agentId),
        compactionCount: params.compactionCount,
        contextTokenBudget: typeof params.contextTokenBudget === "number" && Number.isFinite(params.contextTokenBudget)
            ? params.contextTokenBudget
            : undefined,
        contextUsedTokens: typeof params.contextUsedTokens === "number" && Number.isFinite(params.contextUsedTokens)
            ? params.contextUsedTokens
            : deriveContextPromptTokens({
                lastCallUsage: params.lastCallUsage,
                promptTokens: params.promptTokens,
                usage: params.usage,
            }),
        usage: params.usage
            ? {
                input: params.usage.input,
                output: params.usage.output,
                cacheRead: params.usage.cacheRead,
                cacheWrite: params.usage.cacheWrite,
                total: params.usage.total,
            }
            : undefined,
        lastUsage: params.lastCallUsage
            ? {
                input: params.lastCallUsage.input,
                output: params.lastCallUsage.output,
                cacheRead: params.lastCallUsage.cacheRead,
                cacheWrite: params.lastCallUsage.cacheWrite,
                total: params.lastCallUsage.total,
            }
            : undefined,
    };
}
function prune(now) {
    for (const [key, value] of store) {
        if (value.expiresAt < now) {
            store.delete(key);
        }
    }
    // This handoff is best-effort metadata for an optional hook. Bound bursts so
    // completed runs cannot retain one full snapshot each for the whole TTL.
    pruneMapToMaxSize(store, MAX_REPLY_USAGE_STATE_ENTRIES);
}
export function recordReplyUsageState(runId, snapshot) {
    if (!runId) {
        return;
    }
    const now = Date.now();
    store.set(runId, { snapshot, expiresAt: now + TTL_MS });
    prune(now);
}
export function consumeReplyUsageState(runId) {
    if (!runId) {
        return undefined;
    }
    const value = store.get(runId);
    return value && value.expiresAt >= Date.now() ? value.snapshot : undefined;
}
