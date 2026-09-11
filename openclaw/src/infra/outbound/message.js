import { deriveDurableFinalDeliveryRequirementsForBatch } from "../../channels/message/capabilities.js";
import { sendDurableMessageBatchCore, serializeDurableMessagePayloadOutcomes, } from "../../channels/message/runtime.js";
import { normalizePollInput } from "../../polls.js";
import { createLazyRuntimeModule } from "../../shared/lazy-runtime.js";
import { GATEWAY_CLIENT_NAMES } from "../../utils/message-channel.js";
import { formatErrorMessage } from "../errors.js";
import { resolveMessageChannelSelection } from "./channel-selection.js";
import { resolveOutboundDurableFinalDeliverySupport, } from "./deliver.js";
import { resolveOutboundMessageGatewayOptions, } from "./message-gateway-options.js";
import { createOutboundPayloadPlan, projectOutboundPayloadPlanForDelivery, projectOutboundPayloadPlanForMirror, } from "./payloads.js";
import { normalizeOutboundReplyFacts } from "./reply-policy.js";
import { buildOutboundSessionContext } from "./session-context.js";
import { resolveOutboundTarget } from "./targets.js";
const SEND_BUFFER_MEDIA_URL = "buffer://message-send/attachment";
const loadMessageConfigRuntime = createLazyRuntimeModule(() => import("./message.config.runtime.js"));
// Keep config/runtime loading lazy so importing message helpers does not
// bootstrap plugin registries or gateway clients.
const loadMessageGatewayRuntime = createLazyRuntimeModule(() => import("./message.gateway.runtime.js"));
function normalizeMessagePollDeliveryResult(result) {
    const { channelId, conversationId, ...delivery } = result;
    return {
        ...delivery,
        ...(channelId
            ? { target: { kind: "channel", id: channelId } }
            : conversationId
                ? { target: { kind: "conversation", id: conversationId } }
                : {}),
    };
}
function buildMessagePollResult(params) {
    return {
        channel: params.channel,
        to: params.to,
        question: params.normalized.question,
        options: params.normalized.options,
        maxSelections: params.normalized.maxSelections,
        durationSeconds: params.normalized.durationSeconds ?? null,
        durationHours: params.normalized.durationHours ?? null,
        via: params.via,
        ...(params.dryRun ? { dryRun: true } : { result: params.result }),
    };
}
function assertPollOptionSupport(params) {
    if (typeof params.durationSeconds === "number" &&
        params.outbound.supportsPollDurationSeconds !== true) {
        throw new Error(`durationSeconds is not supported for ${params.channel} polls`);
    }
    if (typeof params.isAnonymous === "boolean" && params.outbound.supportsAnonymousPolls !== true) {
        throw new Error(`isAnonymous is not supported for ${params.channel} polls`);
    }
}
async function resolveRequiredChannel(params) {
    return await resolveMessageChannelSelection({
        cfg: params.cfg,
        channel: params.channel,
    });
}
function deriveRequiredMessageSendCapabilities(params) {
    return deriveDurableFinalDeliveryRequirementsForBatch({
        ...params,
        reconcileUnknownSend: true,
    });
}
async function assertRequiredMessageSendDurability(params) {
    const support = await resolveOutboundDurableFinalDeliverySupport({
        cfg: params.cfg,
        agentId: params.agentId,
        channel: params.channel,
        requirements: deriveRequiredMessageSendCapabilities(params),
    });
    if (support.ok) {
        return;
    }
    const suffix = support.reason === "capability_mismatch" && support.capability
        ? `missing ${support.capability}`
        : support.reason;
    throw new Error(`Required durable message send is unsupported for ${params.channel}: ${suffix}. ` +
        'Use queuePolicy:"best_effort" for best-effort delivery, omit bestEffort:false in message-tool calls, or use a channel with required durable delivery support.');
}
function resolveGatewayOptions(opts) {
    return resolveOutboundMessageGatewayOptions(opts);
}
async function callMessageGateway(params) {
    const { callGatewayLeastPrivilege } = await loadMessageGatewayRuntime();
    const gateway = resolveGatewayOptions(params.gateway);
    // Mint before the local dispatch fence so revocation during RPC is enforced
    // by the Gateway's live operational-run validator, not token freshness.
    const agentRuntimeIdentityToken = await params.gateway?.resolveAgentRuntimeIdentityToken?.();
    await params.onPlatformSendDispatch?.();
    return await callGatewayLeastPrivilege({
        url: gateway.url,
        token: gateway.token,
        method: params.method,
        params: params.params,
        timeoutMs: gateway.timeoutMs,
        clientName: gateway.clientName,
        clientDisplayName: gateway.clientDisplayName,
        mode: gateway.mode,
        agentRuntimeIdentityToken,
    });
}
async function resolveMessageConfig(cfg) {
    if (cfg) {
        return cfg;
    }
    const { getRuntimeConfig } = await loadMessageConfigRuntime();
    return getRuntimeConfig();
}
async function resolveGatewayIdempotencyKey(idempotencyKey) {
    if (idempotencyKey) {
        return idempotencyKey;
    }
    const { randomIdempotencyKey } = await loadMessageGatewayRuntime();
    return randomIdempotencyKey();
}
export async function sendMessage(params) {
    const cfg = await resolveMessageConfig(params.cfg);
    const reply = normalizeOutboundReplyFacts({ reply: params.reply, replyToId: params.replyToId });
    const prepared = params.preparedPlugin
        ? { channel: params.preparedPlugin.id, plugin: params.preparedPlugin }
        : await resolveRequiredChannel({ cfg, channel: params.channel });
    const { channel, plugin } = prepared;
    const deliveryMode = plugin.outbound?.deliveryMode ?? "direct";
    const mediaSources = [params.mediaUrl, ...(params.mediaUrls ?? [])].filter((source) => Boolean(source));
    const hasRealMediaSource = mediaSources.some((source) => source !== SEND_BUFFER_MEDIA_URL);
    const shouldForwardBuffer = deliveryMode === "gateway" && Boolean(params.buffer) && !hasRealMediaSource;
    const mediaUrl = params.mediaUrl ?? (shouldForwardBuffer ? SEND_BUFFER_MEDIA_URL : undefined);
    const mediaUrls = params.mediaUrls ?? (shouldForwardBuffer ? [SEND_BUFFER_MEDIA_URL] : undefined);
    const outboundPayloads = params.payloads && params.payloads.length > 0
        ? params.payloads
        : [
            {
                text: params.content,
                mediaUrl,
                mediaUrls,
                audioAsVoice: params.asVoice === true,
            },
        ];
    const outboundPlan = createOutboundPayloadPlan(outboundPayloads);
    const normalizedPayloads = projectOutboundPayloadPlanForDelivery(outboundPlan);
    const mirrorProjection = projectOutboundPayloadPlanForMirror(outboundPlan);
    const mirrorText = mirrorProjection.text;
    const mirrorMediaUrls = mirrorProjection.mediaUrls;
    const primaryMediaUrl = mirrorMediaUrls[0] ?? mediaUrl ?? null;
    if (params.dryRun) {
        return {
            channel,
            to: params.to,
            via: deliveryMode === "gateway" ? "gateway" : "direct",
            mediaUrl: primaryMediaUrl,
            mediaUrls: mirrorMediaUrls.length ? mirrorMediaUrls : undefined,
            dryRun: true,
        };
    }
    if (deliveryMode !== "gateway" || params.gatewayOwnedDelivery === true) {
        const outboundChannel = channel;
        const resolvedTarget = resolveOutboundTarget({
            channel: outboundChannel,
            plugin,
            to: params.to,
            cfg,
            accountId: params.accountId,
            mode: "explicit",
        });
        if (!resolvedTarget.ok) {
            throw resolvedTarget.error;
        }
        const outboundSession = buildOutboundSessionContext({
            cfg,
            agentId: params.agentId,
            sessionKey: params.requesterSessionKey ?? params.mirror?.sessionKey,
            conversationType: params.conversationType,
            requesterAccountId: params.requesterAccountId ?? params.accountId,
            requesterSenderId: params.requesterSenderId,
            requesterSenderName: params.requesterSenderName,
            requesterSenderUsername: params.requesterSenderUsername,
            requesterSenderE164: params.requesterSenderE164,
        });
        // Public queuePolicy:"required" is the exact-delivery contract preflighted below.
        // Lower-level queue-required callers must leave this internal opt-in unset.
        const requireUnknownSendReconciliation = params.requireUnknownSendReconciliation ?? params.queuePolicy === "required";
        if (requireUnknownSendReconciliation) {
            await assertRequiredMessageSendDurability({
                cfg,
                agentId: params.agentId,
                channel: outboundChannel,
                payloads: normalizedPayloads,
                replyToId: reply?.replyToId,
                threadId: params.threadId,
                silent: params.silent,
            });
        }
        const send = await sendDurableMessageBatchCore({
            cfg,
            channel: outboundChannel,
            to: resolvedTarget.to,
            session: outboundSession,
            runId: params.runId,
            executionIdentityToken: params.executionIdentityToken,
            accountId: params.accountId,
            conversationReadOrigin: params.conversationReadOrigin,
            payloads: normalizedPayloads,
            reply,
            threadId: params.threadId,
            gifPlayback: params.gifPlayback,
            forceDocument: params.forceDocument,
            deps: params.deps,
            bestEffort: params.bestEffort,
            ...(requireUnknownSendReconciliation ? { requireUnknownSendReconciliation: true } : {}),
            durability: params.bestEffort || params.queuePolicy === "best_effort" ? "best_effort" : "required",
            signal: params.abortSignal,
            silent: params.silent,
            mediaAccess: params.mediaAccess,
            formatting: params.parseMode ? { parseMode: params.parseMode } : undefined,
            preparedMessageId: params.preparedMessageId,
            deliveryIntentId: params.deliveryIntentId,
            deliveryCompletion: params.deliveryCompletion,
            reusePendingDeliveryIntent: params.reusePendingDeliveryIntent,
            deliveryRetryOwner: params.deliveryRetryOwner,
            completionRetention: params.completionRetention,
            ...(params.onDeliveryIntent ? { onDeliveryIntent: params.onDeliveryIntent } : {}),
            ...(params.onDeliveryAttempt ? { onDeliveryAttempt: params.onDeliveryAttempt } : {}),
            ...(params.onDeliveryResult ? { onDeliveryResult: params.onDeliveryResult } : {}),
            ...(params.onPlatformSendDispatch
                ? { onPlatformSendDispatch: params.onPlatformSendDispatch }
                : {}),
            skipQueue: params.skipQueue,
            ...(params.onDeliveredPayload ? { onDeliveredPayload: params.onDeliveredPayload } : {}),
            mirror: params.mirror
                ? {
                    ...params.mirror,
                    text: mirrorText || params.content,
                    mediaUrls: mirrorMediaUrls.length ? mirrorMediaUrls : undefined,
                    idempotencyKey: params.mirror.idempotencyKey ?? params.idempotencyKey,
                }
                : undefined,
        });
        const shouldThrowFailure = !params.bestEffort && params.gateway?.clientName !== GATEWAY_CLIENT_NAMES.CLI;
        if (shouldThrowFailure && (send.status === "failed" || send.status === "partial_failed")) {
            throw send.error;
        }
        const results = send.status === "sent" || send.status === "partial_failed" ? send.results : [];
        const payloadOutcomes = serializeDurableMessagePayloadOutcomes(send.payloadOutcomes);
        return {
            channel,
            to: params.to,
            via: "direct",
            mediaUrl: primaryMediaUrl,
            mediaUrls: mirrorMediaUrls.length ? mirrorMediaUrls : undefined,
            result: results.at(-1),
            deliveryStatus: send.status,
            ...(send.status === "suppressed" ? { suppressionReason: send.reason } : {}),
            ...(send.status === "failed" || send.status === "partial_failed"
                ? { error: formatErrorMessage(send.error) }
                : {}),
            ...(send.status === "partial_failed" ? { sentBeforeError: true } : {}),
            ...(payloadOutcomes ? { payloadOutcomes } : {}),
        };
    }
    const result = await callMessageGateway({
        gateway: params.gateway,
        method: "send",
        onPlatformSendDispatch: params.onPlatformSendDispatch,
        params: {
            to: params.to,
            message: params.content,
            mediaUrl,
            mediaUrls: mirrorMediaUrls.length ? mirrorMediaUrls : mediaUrls,
            buffer: shouldForwardBuffer ? params.buffer : undefined,
            filename: shouldForwardBuffer ? params.filename : undefined,
            contentType: shouldForwardBuffer ? params.contentType : undefined,
            asVoice: params.asVoice,
            gifPlayback: params.gifPlayback,
            accountId: params.accountId,
            agentId: params.agentId,
            channel,
            replyToId: reply?.replyToId,
            threadId: params.threadId != null ? String(params.threadId) : undefined,
            forceDocument: params.forceDocument,
            silent: params.silent,
            parseMode: params.parseMode,
            sessionKey: params.mirror?.sessionKey,
            idempotencyKey: await resolveGatewayIdempotencyKey(params.idempotencyKey),
        },
    });
    return {
        channel,
        to: params.to,
        via: "gateway",
        mediaUrl: primaryMediaUrl,
        mediaUrls: mirrorMediaUrls.length ? mirrorMediaUrls : undefined,
        result,
    };
}
export async function sendPoll(params) {
    const cfg = await resolveMessageConfig(params.cfg);
    const prepared = params.preparedPlugin
        ? { channel: params.preparedPlugin.id, plugin: params.preparedPlugin }
        : await resolveRequiredChannel({ cfg, channel: params.channel });
    const { channel, plugin } = prepared;
    const pollInput = {
        question: params.question,
        options: params.options,
        maxSelections: params.maxSelections,
        durationSeconds: params.durationSeconds,
        durationHours: params.durationHours,
    };
    const outbound = plugin.outbound;
    if (!outbound?.sendPoll) {
        throw new Error(`Unsupported poll channel: ${channel}`);
    }
    const deliveryMode = outbound.deliveryMode ?? "direct";
    const normalized = outbound.pollMaxOptions
        ? normalizePollInput(pollInput, { maxOptions: outbound.pollMaxOptions })
        : normalizePollInput(pollInput);
    if (params.dryRun) {
        return buildMessagePollResult({
            channel,
            to: params.to,
            normalized,
            via: deliveryMode === "gateway" ? "gateway" : "direct",
            dryRun: true,
        });
    }
    assertPollOptionSupport({
        channel,
        outbound,
        durationSeconds: params.durationSeconds,
        isAnonymous: params.isAnonymous,
    });
    if (deliveryMode !== "gateway") {
        const resolvedTarget = resolveOutboundTarget({
            channel,
            plugin,
            to: params.to,
            cfg,
            accountId: params.accountId,
            mode: "explicit",
        });
        if (!resolvedTarget.ok) {
            throw resolvedTarget.error;
        }
        const result = await outbound.sendPoll({
            cfg,
            to: resolvedTarget.to,
            poll: normalized,
            content: params.content,
            accountId: params.accountId,
            threadId: params.threadId,
            silent: params.silent,
            isAnonymous: params.isAnonymous,
            sessionKey: params.sessionKey,
            inboundEventKind: params.inboundEventKind,
            onPlatformSendDispatch: params.onPlatformSendDispatch,
        });
        return buildMessagePollResult({
            channel,
            to: params.to,
            normalized,
            via: "direct",
            result: normalizeMessagePollDeliveryResult(result),
        });
    }
    const result = await callMessageGateway({
        gateway: params.gateway,
        method: "poll",
        params: {
            to: params.to,
            question: normalized.question,
            options: normalized.options,
            maxSelections: normalized.maxSelections,
            durationSeconds: normalized.durationSeconds,
            durationHours: normalized.durationHours,
            threadId: params.threadId,
            silent: params.silent,
            isAnonymous: params.isAnonymous,
            channel,
            accountId: params.accountId,
            idempotencyKey: await resolveGatewayIdempotencyKey(params.idempotencyKey),
        },
    });
    return buildMessagePollResult({
        channel,
        to: params.to,
        normalized,
        via: "gateway",
        result: normalizeMessagePollDeliveryResult(result),
    });
}
