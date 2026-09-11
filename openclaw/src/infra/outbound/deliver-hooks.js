import { copyReplyPayloadMetadata } from "../../auto-reply/reply-payload.js";
import { finalizeInboundContext } from "../../auto-reply/reply/inbound-context.js";
import { markReplyDispatchBeforeDeliverDeadlineOwned, } from "../../auto-reply/reply/reply-dispatcher.js";
// Applies outbound hooks and shapes stable delivery outcomes/errors.
import { runReplyPayloadSendingHook } from "../../auto-reply/reply/reply-payload-sending-hook.js";
import { consumeReplyUsageState } from "../../auto-reply/reply/reply-usage-state.js";
import { deriveInboundMessageHookContext, resolveInboundReplyHookTarget, toPluginMessageContext, } from "../../hooks/message-hook-mappers.js";
import { hasOutboundReplyContent } from "../../plugin-sdk/reply-payload.js";
import { getGlobalHookRunner } from "../../plugins/hook-runner-global.js";
import { formatErrorMessage } from "../errors.js";
import { normalizeEmptyPayloadForDelivery } from "./deliver-payload.js";
import { OutboundDeliveryError, } from "./deliver-types.js";
import { summarizeOutboundPayloadForTransport, } from "./payloads.js";
export function buildInboundReplyPayloadSendingBeforeDeliver(ctx, runState, onSuppressed) {
    const finalized = finalizeInboundContext(ctx);
    const hookCtx = deriveInboundMessageHookContext(finalized);
    return markReplyDispatchBeforeDeliverDeadlineOwned(async (payload, info) => {
        const runId = runState.runId;
        const hookedPayload = await runReplyPayloadSendingHook({
            payload,
            kind: info.kind,
            channel: finalized.Surface ?? finalized.Provider,
            sessionKey: finalized.SessionKey,
            runId,
            usageState: consumeReplyUsageState(runId),
            context: { ...toPluginMessageContext(hookCtx), runId },
        });
        if (!hookedPayload) {
            await onSuppressed?.(payload, info, "cancelled_by_reply_payload_sending_hook");
            return null;
        }
        if (!hasOutboundReplyContent(hookedPayload)) {
            await onSuppressed?.(hookedPayload, info, "empty_after_reply_payload_sending_hook");
            return null;
        }
        return hookedPayload;
    });
}
/** Legacy dispatcher-owned `message_sending` stage retained for low-level SDK compatibility. */
export function buildLegacyInboundMessageSendingBeforeDeliver(ctx) {
    const hookRunner = getGlobalHookRunner();
    if (!hookRunner?.hasHooks("message_sending")) {
        return undefined;
    }
    const finalized = finalizeInboundContext(ctx);
    const hookCtx = deriveInboundMessageHookContext(finalized);
    const replyTarget = resolveInboundReplyHookTarget(finalized, hookCtx);
    return markReplyDispatchBeforeDeliverDeadlineOwned(async (payload) => {
        if (!payload.text) {
            return payload;
        }
        const result = await hookRunner.runMessageSending({ content: payload.text, to: replyTarget }, toPluginMessageContext(hookCtx));
        if (result?.cancel) {
            return null;
        }
        return result?.content == null
            ? payload
            : copyReplyPayloadMetadata(payload, { ...payload, text: result.content });
    });
}
/** Run media-aware message policy before a core owner can capture projected output. */
export function buildProjectedInboundMessageSendingBeforeDeliver(ctx) {
    const finalized = finalizeInboundContext(ctx);
    const hookCtx = deriveInboundMessageHookContext(finalized);
    const replyTarget = resolveInboundReplyHookTarget(finalized, hookCtx);
    return markReplyDispatchBeforeDeliverDeadlineOwned(async (payload) => {
        const hookRunner = getGlobalHookRunner();
        const hookResult = await applyMessageSendingHook({
            hookRunner,
            enabled: hookRunner?.hasHooks("message_sending") ?? false,
            payload,
            payloadSummary: summarizeOutboundPayloadForTransport(payload),
            to: replyTarget,
            channel: hookCtx.channelId,
            accountId: hookCtx.accountId,
            replyToId: payload.replyToId ?? finalized.ReplyToIdFull ?? finalized.ReplyToId,
            threadId: finalized.MessageThreadId,
            sessionKey: finalized.SessionKey,
        });
        if (hookResult.cancelled) {
            return null;
        }
        return normalizeEmptyPayloadForDelivery(hookResult.payload);
    });
}
export async function applyMessageSendingHook(params) {
    if (!params.enabled) {
        return {
            cancelled: false,
            contentRewritten: false,
            payload: params.payload,
            payloadSummary: params.payloadSummary,
        };
    }
    try {
        const sendingResult = await params.hookRunner.runMessageSending({
            to: params.to,
            content: params.payloadSummary.hookContent ?? params.payloadSummary.text,
            replyToId: params.replyToId ?? undefined,
            threadId: params.threadId ?? undefined,
            metadata: {
                channel: params.channel,
                accountId: params.accountId,
                mediaUrls: params.payloadSummary.mediaUrls,
            },
        }, {
            channelId: params.channel,
            accountId: params.accountId ?? undefined,
            conversationId: params.to,
            ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
        });
        if (sendingResult?.cancel) {
            return {
                cancelled: true,
                ...(sendingResult.cancelReason ? { cancelReason: sendingResult.cancelReason } : {}),
                ...(sendingResult.metadata ? { hookMetadata: sendingResult.metadata } : {}),
                contentRewritten: false,
                payload: params.payload,
                payloadSummary: params.payloadSummary,
            };
        }
        if (sendingResult?.content == null) {
            return {
                cancelled: false,
                contentRewritten: false,
                payload: params.payload,
                payloadSummary: params.payloadSummary,
            };
        }
        if (params.payloadSummary.hookContent && !params.payloadSummary.text) {
            const spokenText = sendingResult.content;
            return {
                cancelled: false,
                contentRewritten: true,
                payload: {
                    ...params.payload,
                    spokenText,
                },
                payloadSummary: {
                    ...params.payloadSummary,
                    hookContent: spokenText,
                },
            };
        }
        const payload = {
            ...params.payload,
            text: sendingResult.content,
        };
        return {
            cancelled: false,
            contentRewritten: true,
            payload,
            payloadSummary: {
                ...params.payloadSummary,
                text: sendingResult.content,
            },
        };
    }
    catch {
        // Don't block delivery on hook failure.
        return {
            cancelled: false,
            contentRewritten: false,
            payload: params.payload,
            payloadSummary: params.payloadSummary,
        };
    }
}
export async function applyReplyPayloadSendingHook(params) {
    if (!params.hook) {
        return { cancelled: false, payload: params.payload, changed: false };
    }
    const nextPayload = await runReplyPayloadSendingHook({
        payload: params.payload,
        kind: params.hook.kind,
        ...(params.hook.channel ? { channel: params.hook.channel } : {}),
        ...(params.hook.sessionKey ? { sessionKey: params.hook.sessionKey } : {}),
        ...(params.hook.runId ? { runId: params.hook.runId } : {}),
        context: params.hook.context,
    });
    if (!nextPayload) {
        return { cancelled: true, payload: params.payload, changed: false };
    }
    return {
        cancelled: false,
        payload: nextPayload,
        changed: nextPayload !== params.payload,
    };
}
export function toOutboundDeliveryError(params) {
    if (params.error instanceof OutboundDeliveryError) {
        return params.error;
    }
    return new OutboundDeliveryError(formatErrorMessage(params.error), {
        cause: params.error,
        results: params.results,
        payloadOutcomes: params.payloadOutcomes,
        stage: params.stage,
    });
}
export function suppressedPayloadOutcome(params) {
    return {
        index: params.index,
        status: "suppressed",
        reason: params.reason,
        ...(params.hookEffect ? { hookEffect: params.hookEffect } : {}),
    };
}
/** Adds directive-derived media to the queue copy before spool custody. */
