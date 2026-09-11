// Reply-prefix context helpers shared by channel reply dispatchers.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveAgentIdentity, resolveEffectiveMessagesConfig } from "../agents/identity.js";
import { extractShortModelName, } from "../auto-reply/reply/response-prefix-template.js";
/**
 * Creates response-prefix options and a live context provider for the selected model.
 */
export function createReplyPrefixContext(params) {
    const { cfg, agentId } = params;
    const prefixContext = {
        identityName: normalizeOptionalString(resolveAgentIdentity(cfg, agentId)?.name),
    };
    const onModelSelected = (ctx) => {
        // Mutate the object directly instead of reassigning to ensure closures see updates.
        prefixContext.provider = ctx.provider;
        prefixContext.model = extractShortModelName(ctx.model);
        prefixContext.modelFull = `${ctx.provider}/${ctx.model}`;
        prefixContext.thinkingLevel = ctx.thinkLevel ?? "off";
    };
    return {
        prefixContext,
        responsePrefix: resolveEffectiveMessagesConfig(cfg, agentId, {
            channel: params.channel,
            accountId: params.accountId,
        }).responsePrefix,
        responsePrefixContextProvider: () => prefixContext,
        onModelSelected,
    };
}
/**
 * Creates the reply-prefix options object expected by `getReply` call sites.
 */
export function createReplyPrefixOptions(params) {
    const { responsePrefix, responsePrefixContextProvider, onModelSelected } = createReplyPrefixContext(params);
    return {
        responsePrefix,
        responsePrefixContextProvider,
        onModelSelected,
    };
}
