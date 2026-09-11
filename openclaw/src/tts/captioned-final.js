import { copyReplyPayloadMetadata, isReplyPayloadTerminalContent, } from "../auto-reply/reply-payload.js";
import { resolveChannelTtsVoiceDelivery } from "../channels/plugins/tts-capabilities.js";
import { createTtsDirectiveTextStreamCleaner } from "./directives.js";
import { resolveStatusTtsSnapshot } from "./status-config.js";
import { resolveConfiguredTtsMode } from "./tts-config.js";
export function shouldDeferFinalTtsText(params) {
    if (!resolveChannelTtsVoiceDelivery(params.channelId)?.captionedFinalText) {
        return false;
    }
    if (resolveConfiguredTtsMode(params.cfg, {
        agentId: params.agentId,
        channelId: params.channelId,
        accountId: params.accountId,
    }) !== "final") {
        return false;
    }
    const status = resolveStatusTtsSnapshot({
        cfg: params.cfg,
        sessionAuto: params.ttsAuto,
        agentId: params.agentId,
        channelId: params.channelId,
        accountId: params.accountId,
    });
    return (status != null &&
        status.autoMode !== "off" &&
        status.autoMode !== "tagged" &&
        (status.autoMode !== "inbound" || params.inboundAudio));
}
export function mergeDeferredFinalText(streamedText, finalText) {
    const streamed = streamedText.trim();
    const final = finalText?.trim() ?? "";
    if (!streamed) {
        return final;
    }
    if (!final || streamed === final || streamed.startsWith(final)) {
        return streamed;
    }
    if (final.startsWith(streamed)) {
        return final;
    }
    return `${streamed}\n${final}`;
}
export function isCaptionedFinalTextPayload(payload) {
    return isReplyPayloadTerminalContent(payload);
}
export function cleanDeferredFinalText(text) {
    if (!text) {
        return "";
    }
    const cleaner = createTtsDirectiveTextStreamCleaner();
    return `${cleaner.push(text)}${cleaner.flush()}`.replace(/[ \t]+\n/gu, "\n");
}
export function buildCaptionedFinalTextFallback(payload) {
    return copyReplyPayloadMetadata(payload, {
        text: payload.text,
        delivery: payload.delivery,
        replyToId: payload.replyToId,
        replyToTag: payload.replyToTag,
        replyToCurrent: payload.replyToCurrent,
    });
}
