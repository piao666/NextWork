import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveAgentDeliveryPlanWithSessionRoute, resolveAgentOutboundTarget, } from "../../infra/outbound/agent-delivery.js";
import { resolveMessageChannelSelection } from "../../infra/outbound/channel-selection.js";
import { normalizeDeliveryContext, } from "../../utils/delivery-context.shared.js";
import { INTERNAL_MESSAGE_CHANNEL, isDeliverableMessageChannel, } from "../../utils/message-channel.js";
export function clearPendingFinalDelivery(entry, updatedAt) {
    return {
        ...entry,
        pendingFinalDelivery: undefined,
        restartRecoveryForceSafeTools: undefined,
        restartRecoveryDeliveryMediaUrls: undefined,
        restartRecoveryDisableMessageTool: undefined,
        restartRecoverySuppressTextDelivery: undefined,
        updatedAt,
    };
}
export async function prepareCurrentRunDelivery(params) {
    const { cfg, opts, sessionEntry } = params;
    if (opts.deliver !== true) {
        return undefined;
    }
    const buildPlan = async (requestedChannel, preparedPlugin) => await resolveAgentDeliveryPlanWithSessionRoute({
        cfg,
        agentId: params.agentId,
        currentSessionKey: params.currentSessionKey,
        sessionEntry,
        requestedChannel,
        explicitTo: opts.replyTo ?? opts.to,
        explicitThreadId: opts.threadId,
        accountId: opts.replyAccountId ?? opts.accountId,
        wantsDelivery: true,
        turnSourceChannel: opts.runContext?.messageChannel ?? opts.messageChannel,
        turnSourceTo: opts.runContext?.currentChannelId ?? opts.to,
        turnSourceAccountId: opts.runContext?.accountId ?? opts.accountId,
        turnSourceThreadId: opts.runContext?.currentThreadTs ?? opts.threadId,
        preparedPlugin,
    });
    let deliveryPlan = await buildPlan(opts.replyChannel ?? opts.channel);
    const explicitChannelHint = normalizeOptionalString(opts.replyChannel ?? opts.channel);
    const explicitThreadId = opts.threadId != null && opts.threadId !== "" ? opts.threadId : undefined;
    if (deliveryPlan.resolvedChannel === INTERNAL_MESSAGE_CHANNEL && !explicitChannelHint) {
        const selection = await resolveMessageChannelSelection({ cfg });
        deliveryPlan = await buildPlan(selection.channel, selection.plugin);
    }
    if (deliveryPlan.targetResolutionError) {
        throw deliveryPlan.targetResolutionError;
    }
    if (!isDeliverableMessageChannel(deliveryPlan.resolvedChannel)) {
        throw new Error("delivery channel is required: pass --channel/--reply-channel or use a main session with a previous channel");
    }
    const targetMode = opts.deliveryTargetMode ??
        deliveryPlan.deliveryTargetMode ??
        ((opts.replyTo ?? opts.to) ? "explicit" : "implicit");
    const resolved = resolveAgentOutboundTarget({
        cfg,
        plan: deliveryPlan,
        targetMode,
        validateExplicitTarget: true,
    });
    if (resolved.resolvedTarget && !resolved.resolvedTarget.ok) {
        throw resolved.resolvedTarget.error;
    }
    const resolvedTo = resolved.resolvedTo;
    if (!resolvedTo) {
        throw new Error(`delivery target is required for ${deliveryPlan.resolvedChannel}`);
    }
    const threadId = targetMode === "explicit"
        ? (explicitThreadId ??
            (deliveryPlan.baseDelivery.threadIdSource === "explicit"
                ? deliveryPlan.resolvedThreadId
                : undefined))
        : deliveryPlan.resolvedThreadId;
    const context = normalizeDeliveryContext({
        channel: deliveryPlan.resolvedChannel,
        to: resolvedTo,
        accountId: deliveryPlan.resolvedAccountId,
        threadId,
    });
    return context ? { context, targetMode } : undefined;
}
export function createAgentCommandSessionWorkingCopy(params) {
    const result = {};
    if (params.sessionEntry) {
        result.sessionEntry = { ...params.sessionEntry };
    }
    if (params.sessionStore || params.sessionKey) {
        result.sessionStore = {};
    }
    if (params.sessionKey && result.sessionEntry && result.sessionStore) {
        result.sessionStore[params.sessionKey] = result.sessionEntry;
    }
    return result;
}
export function resolveInternalSessionEffectsSource(params) {
    if (!params.storePath || !params.sessionKey) {
        return undefined;
    }
    return {
        agentId: params.agentId,
        sessionId: params.sessionId,
        sessionKey: params.sessionKey,
        storePath: params.storePath,
    };
}
