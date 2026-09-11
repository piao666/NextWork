import { ensureConfiguredBindingBuiltinsRegistered } from "./configured-binding-builtins.js";
import { resolveCompiledBindingRegistry } from "./configured-binding-compiler.js";
import { materializeConfiguredBindingRecord, resolveMatchingConfiguredBinding, toConfiguredBindingConversationRef, } from "./configured-binding-match.js";
import { resolveConfiguredBindingRecordBySessionKeyFromRegistry } from "./configured-binding-session-lookup.js";
function resolveMaterializedConfiguredBinding(params) {
    const conversation = toConfiguredBindingConversationRef(params.conversation);
    if (!conversation) {
        return null;
    }
    const rules = resolveCompiledBindingRegistry(params.cfg).rulesByChannel.get(conversation.channel);
    if (!rules || rules.length === 0) {
        return null;
    }
    const resolved = resolveMatchingConfiguredBinding({
        rules,
        conversation,
    });
    if (!resolved) {
        return null;
    }
    // Matching returns provider-specific target facts; materialization turns them into the
    // persisted session binding record and stateful target descriptor used at runtime.
    return {
        conversation,
        resolved,
        materializedTarget: materializeConfiguredBindingRecord({
            rule: resolved.rule,
            accountId: conversation.accountId,
            conversation: resolved.match,
        }),
    };
}
/**
 * Warms and counts the compiled configured binding registry for a config snapshot.
 */
export function primeConfiguredBindingRegistry(params) {
    ensureConfiguredBindingBuiltinsRegistered();
    const { rulesByChannel } = resolveCompiledBindingRegistry(params.cfg);
    return {
        bindingCount: [...rulesByChannel.values()].reduce((sum, rules) => sum + rules.length, 0),
        channelCount: rulesByChannel.size,
    };
}
/**
 * Resolves a configured binding record from explicit channel/account/conversation ids.
 */
export function resolveConfiguredBindingRecord(params) {
    ensureConfiguredBindingBuiltinsRegistered();
    return (resolveMaterializedConfiguredBinding({
        cfg: params.cfg,
        conversation: {
            channel: params.channel,
            accountId: params.accountId,
            conversationId: params.conversationId,
            parentConversationId: params.parentConversationId,
        },
    })?.materializedTarget ?? null);
}
/**
 * Resolves the full configured binding match, including compiled rule and match diagnostics.
 */
export function resolveConfiguredBinding(params) {
    ensureConfiguredBindingBuiltinsRegistered();
    const resolved = resolveMaterializedConfiguredBinding(params);
    if (!resolved) {
        return null;
    }
    return {
        conversation: resolved.conversation,
        compiledBinding: resolved.resolved.rule,
        match: resolved.resolved.match,
        ...resolved.materializedTarget,
    };
}
/**
 * Resolves a configured binding record by the stateful target session key.
 */
export function resolveConfiguredBindingRecordBySessionKey(params) {
    ensureConfiguredBindingBuiltinsRegistered();
    return resolveConfiguredBindingRecordBySessionKeyFromRegistry({
        registry: resolveCompiledBindingRegistry(params.cfg),
        sessionKey: params.sessionKey,
    });
}
