/** Source-reply visibility and suppression policy for auto-reply delivery. */
import { normalizeChatType } from "../../channels/chat-type.js";
import { INTERNAL_MESSAGE_CHANNEL, normalizeMessageChannel } from "../../utils/message-channel.js";
import { resolveCommandTurnContext } from "../command-turn-context.js";
import { isExplicitCommandTurnContext } from "../command-turn-detection.js";
function toSessionStableDeliveryModeContext(ctx) {
    return {
        ChatType: ctx.ChatType,
        Provider: ctx.Provider,
        Surface: ctx.Surface,
        ExplicitDeliverRoute: ctx.ExplicitDeliverRoute,
    };
}
/** Returns true when the turn explicitly invoked a source-visible command. */
export function isExplicitSourceReplyCommand(ctx, cfg) {
    return isExplicitCommandTurnContext(ctx, cfg);
}
/**
 * Room events remain ambient despite stale mention/direct facts. Explicit commands stay directed
 * because their parsed command context is authoritative.
 */
export function isDirectedSourceReplyTurn(ctx, cfg, isDirectChat, inboundEventKind = ctx.InboundEventKind) {
    return (isExplicitSourceReplyCommand(ctx, cfg) ||
        (inboundEventKind !== "room_event" && (isDirectChat || ctx.WasMentioned === true)));
}
/** Returns true for text slash commands that lack authorization metadata. */
export function isUnauthorizedTextSlashCommand(ctx) {
    const commandTurn = resolveCommandTurnContext(ctx);
    return (commandTurn.kind === "text-slash" &&
        !commandTurn.authorized &&
        (commandTurn.commandName !== undefined || commandTurn.body?.trim().startsWith("/") === true));
}
function isInternalRoomEvent(ctx) {
    return ctx.InboundEventKind === "room_event" && isInternalSourceReplyChannel(ctx);
}
/** Returns true for internal message-channel turns that should remain local. */
export function isInternalSourceReplyChannel(ctx) {
    const providerChannel = normalizeMessageChannel(ctx.Provider);
    const surfaceChannel = normalizeMessageChannel(ctx.Surface);
    const currentSurface = providerChannel ?? surfaceChannel;
    return (currentSurface === INTERNAL_MESSAGE_CHANNEL &&
        (surfaceChannel === INTERNAL_MESSAGE_CHANNEL || !surfaceChannel) &&
        ctx.ExplicitDeliverRoute !== true);
}
/** Resolves whether normal final text should auto-deliver or require the message tool. */
export function resolveSourceReplyDeliveryMode(params) {
    if (params.strictMessageToolOnly === true) {
        return "message_tool_only";
    }
    if (params.ctx.InboundEventKind === "room_event" && !isInternalRoomEvent(params.ctx)) {
        return "message_tool_only";
    }
    if (params.requested &&
        (params.requested !== "message_tool_only" || params.messageToolAvailable !== false)) {
        return params.requested;
    }
    if (isExplicitSourceReplyCommand(params.ctx, params.cfg)) {
        return "automatic";
    }
    const chatType = normalizeChatType(params.ctx.ChatType);
    if ((chatType === "group" || chatType === "channel") &&
        isUnauthorizedTextSlashCommand(params.ctx)) {
        return "message_tool_only";
    }
    let mode;
    if (chatType === "group" || chatType === "channel") {
        const configuredMode = params.cfg.messages?.groupChat?.visibleReplies ?? params.cfg.messages?.visibleReplies;
        mode = configuredMode === "message_tool" ? "message_tool_only" : "automatic";
    }
    else {
        const configuredMode = params.cfg.messages?.visibleReplies ??
            (isInternalSourceReplyChannel(params.ctx) ? "automatic" : params.defaultVisibleReplies);
        mode = configuredMode === "message_tool" ? "message_tool_only" : "automatic";
    }
    if (mode === "message_tool_only" && params.messageToolAvailable === false) {
        return "automatic";
    }
    return mode;
}
/** Returns true when a lifecycle turn must not redefine session-stable reply policy. */
export function isSyntheticSourceReplyTurn(params) {
    return (params.isHeartbeat === true ||
        params.inputProvenance?.kind === "inter_session" ||
        params.inputProvenance?.kind === "internal_system");
}
/** Resolves source delivery, hooks, lifecycle, and typing suppression flags. */
export function resolveSourceReplyVisibilityPolicy(params) {
    const sourceReplyDeliveryMode = resolveSourceReplyDeliveryMode({
        cfg: params.cfg,
        ctx: params.ctx,
        requested: params.requested,
        strictMessageToolOnly: params.strictMessageToolOnly,
        messageToolAvailable: params.messageToolAvailable,
        defaultVisibleReplies: params.defaultVisibleReplies,
    });
    const hasStableTurnOverride = !isSyntheticSourceReplyTurn({
        inputProvenance: params.ctx.InputProvenance,
        isHeartbeat: params.isHeartbeat,
    }) &&
        (params.requested !== undefined || isExplicitSourceReplyCommand(params.ctx, params.cfg));
    const sessionStableSourceReplyDeliveryMode = hasStableTurnOverride
        ? sourceReplyDeliveryMode
        : resolveSourceReplyDeliveryMode({
            cfg: params.cfg,
            ctx: toSessionStableDeliveryModeContext(params.ctx),
            messageToolAvailable: params.sessionStableMessageToolAvailable ?? params.messageToolAvailable,
            defaultVisibleReplies: params.defaultVisibleReplies,
        });
    const sendPolicyDenied = params.sendPolicy === "deny";
    const suppressAutomaticSourceDelivery = sourceReplyDeliveryMode === "message_tool_only";
    const suppressDelivery = sendPolicyDenied || suppressAutomaticSourceDelivery;
    const deliverySuppressionReason = sendPolicyDenied
        ? "sendPolicy: deny"
        : suppressAutomaticSourceDelivery
            ? "sourceReplyDeliveryMode: message_tool_only"
            : "";
    return {
        sourceReplyDeliveryMode,
        sessionStableSourceReplyDeliveryMode,
        sendPolicyDenied,
        suppressAutomaticSourceDelivery,
        suppressDelivery,
        suppressHookUserDelivery: params.suppressAcpChildUserDelivery === true || suppressDelivery,
        suppressHookReplyLifecycle: sendPolicyDenied ||
            params.suppressAcpChildUserDelivery === true ||
            params.explicitSuppressTyping === true ||
            params.shouldSuppressTyping === true,
        suppressTyping: sendPolicyDenied ||
            params.explicitSuppressTyping === true ||
            params.shouldSuppressTyping === true,
        deliverySuppressionReason,
    };
}
