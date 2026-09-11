import { formatErrorMessage } from "../errors.js";
import { resolveOutboundChannelMessageAdapter } from "./channel-resolution.js";
export function buildUnknownSendContext(params) {
    const { entry } = params;
    return {
        cfg: params.cfg,
        queueId: entry.id,
        channel: entry.channel,
        to: entry.to,
        ...(entry.accountId !== undefined ? { accountId: entry.accountId } : {}),
        enqueuedAt: entry.enqueuedAt,
        retryCount: entry.retryCount,
        ...(entry.platformSendStartedAt !== undefined
            ? { platformSendStartedAt: entry.platformSendStartedAt }
            : {}),
        ...(entry.effectiveReplyToId !== undefined
            ? { effectiveReplyToId: entry.effectiveReplyToId }
            : {}),
        payloads: params.payloads,
        ...(entry.renderedBatchPlan ? { renderedBatchPlan: entry.renderedBatchPlan } : {}),
        ...(entry.reply ? { replyToId: entry.reply.replyToId } : {}),
        ...(entry.reply?.source === "implicit" ? { replyToMode: entry.reply.mode } : {}),
        ...(entry.threadId !== undefined ? { threadId: entry.threadId } : {}),
        ...(entry.silent !== undefined ? { silent: entry.silent } : {}),
    };
}
/** Reconciles provider state without applying or rediscovering outbound policy. */
export async function reconcileUnknownQueuedDelivery(params) {
    const adapter = resolveOutboundChannelMessageAdapter({
        channel: params.entry.channel,
        cfg: params.cfg,
        agentId: params.entry.session?.agentId,
        allowBootstrap: true,
    });
    if (adapter?.durableFinal?.capabilities?.reconcileUnknownSend !== true) {
        return null;
    }
    const reconcileUnknownSend = adapter.durableFinal.reconcileUnknownSend;
    if (!reconcileUnknownSend) {
        return null;
    }
    const { entry } = params;
    try {
        return await reconcileUnknownSend(buildUnknownSendContext(params));
    }
    catch (error) {
        const message = formatErrorMessage(error);
        params.warn(`Delivery entry ${entry.id} unknown-send reconciliation failed: ${message}`);
        return { status: "unresolved", error: message, retryable: true };
    }
}
