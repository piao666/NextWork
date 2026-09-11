/** Builds normalized command context from inbound message and authorization state. */
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { normalizeAnyChannelId } from "../../channels/registry.js";
import { resolveCommandAuthorization } from "../command-auth.js";
import { normalizeCommandBody } from "../commands-registry-normalize.js";
import { stripMentions } from "./mentions.js";
/** Selection and execution must bind to the same channel, including origin-routed turns. */
export function resolveCommandChannel(ctx) {
    return normalizeLowercaseStringOrEmpty(ctx.OriginatingChannel ?? ctx.Provider ?? ctx.Surface);
}
/** Builds command routing/auth metadata consumed by command handlers. */
export function buildCommandContext(params) {
    const { ctx, cfg, agentId, sessionKey, isGroup, triggerBodyNormalized } = params;
    const auth = resolveCommandAuthorization({
        ctx,
        cfg,
        commandAuthorized: params.commandAuthorized,
    });
    const surface = normalizeLowercaseStringOrEmpty(ctx.Surface ?? ctx.Provider);
    const channel = resolveCommandChannel(ctx);
    const from = auth.from ?? normalizeOptionalString(ctx.SenderId);
    const to = auth.to ?? normalizeOptionalString(ctx.OriginatingTo);
    const abortKey = sessionKey ?? from ?? to;
    const channelId = normalizeAnyChannelId(channel) ??
        (channel ? channel : undefined);
    const rawBodyNormalized = triggerBodyNormalized;
    const commandBodyNormalized = normalizeCommandBody(isGroup ? stripMentions(rawBodyNormalized, ctx, cfg, agentId) : rawBodyNormalized, { botUsername: ctx.BotUsername });
    return {
        surface,
        channel,
        channelId: channelId ?? auth.providerId,
        accountId: normalizeOptionalString(ctx.AccountId),
        ownerList: auth.ownerList,
        senderIsOwner: auth.senderIsOwner,
        isAuthorizedSender: auth.isAuthorizedSender,
        senderId: auth.senderId,
        abortKey,
        rawBodyNormalized,
        commandBodyNormalized,
        from,
        to,
    };
}
