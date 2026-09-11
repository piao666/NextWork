import { isRecord } from "@openclaw/normalization-core/record-coerce";
/**
 * Mention-pattern policy resolver.
 *
 * Applies provider and conversation allow/deny rules to mention pattern matching.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
function normalizeIdList(values) {
    const normalized = new Set();
    for (const value of values ?? []) {
        const next = normalizeOptionalString(value);
        if (next) {
            normalized.add(next);
        }
    }
    return normalized;
}
function isMentionPatternsPolicyConfig(value) {
    return isRecord(value);
}
function resolveProviderMentionPatternsPolicy(cfg, provider) {
    if (!cfg || !provider) {
        return undefined;
    }
    const channelConfig = cfg.channels?.[provider];
    const policy = isRecord(channelConfig) ? channelConfig.mentionPatterns : undefined;
    return isMentionPatternsPolicyConfig(policy) ? policy : undefined;
}
/**
 * Resolves provider-scoped mention-pattern policy for a single conversation.
 */
export function resolveMentionPatternPolicy(params) {
    const conversationId = normalizeOptionalString(params.conversationId ?? undefined) ?? undefined;
    const providerPolicy = params.providerPolicy ?? resolveProviderMentionPatternsPolicy(params.cfg, params.provider);
    const effectiveMode = providerPolicy?.mode === "allow" || providerPolicy?.mode === "deny"
        ? providerPolicy.mode
        : "allow";
    const allowMatched = conversationId != null && normalizeIdList(providerPolicy?.allowIn).has(conversationId);
    const denyMatched = conversationId != null && normalizeIdList(providerPolicy?.denyIn).has(conversationId);
    // Deny always wins. In allow mode everything is enabled except explicit denies; in deny mode
    // only explicitly allowed conversations are enabled.
    const enabled = effectiveMode === "allow" ? !denyMatched : allowMatched && !denyMatched;
    return { effectiveMode, allowMatched, denyMatched, enabled };
}
