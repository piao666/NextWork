import { resolveSendableOutboundReplyParts } from "openclaw/plugin-sdk/reply-payload";
import { sanitizeUserFacingText } from "../../agents/embedded-agent-helpers/sanitize-user-facing-text.js";
import { renderUserFacingText } from "../../agents/embedded-agent-helpers/user-facing-text.js";
import { logVerbose } from "../../globals.js";
import { stripHeartbeatToken } from "../heartbeat.js";
import { HEARTBEAT_TOKEN, isSilentReplyPrefixText, isSilentReplyText, SILENT_REPLY_TOKEN, startsWithSilentToken, stripLeadingSilentToken, } from "../tokens.js";
import { createBlockReplyDeliveryHandler } from "./reply-delivery.js";
/** Builds the channel-presentation callbacks shared by CLI and embedded runs. */
export function createAgentTurnPresentation(params) {
    const classifyStreamingPartial = (payload) => {
        let text = payload.text;
        const reply = resolveSendableOutboundReplyParts(payload);
        if (params.turn.followupRun.run.silentExpected) {
            return { skip: true };
        }
        if (!params.turn.isHeartbeat && text?.includes("HEARTBEAT_OK")) {
            const stripped = stripHeartbeatToken(text, { mode: "message" });
            if (stripped.didStrip && !params.heartbeatState.didLogStrip) {
                params.heartbeatState.didLogStrip = true;
                logVerbose("Stripped stray HEARTBEAT_OK token from reply");
            }
            if (stripped.shouldSkip && !reply.hasMedia) {
                return { skip: true };
            }
            text = stripped.text;
        }
        if (isSilentReplyText(text, SILENT_REPLY_TOKEN)) {
            return { skip: true };
        }
        if (isSilentReplyPrefixText(text, SILENT_REPLY_TOKEN) ||
            isSilentReplyPrefixText(text, HEARTBEAT_TOKEN)) {
            return { skip: true };
        }
        if (text && startsWithSilentToken(text, SILENT_REPLY_TOKEN)) {
            text = stripLeadingSilentToken(text, SILENT_REPLY_TOKEN);
        }
        if (!text) {
            return reply.hasMedia ? { text: undefined, skip: false } : { skip: true };
        }
        return { text, skip: false };
    };
    const sanitizeStreamingText = (text, errorContext) => {
        if (!text) {
            return { skip: true };
        }
        const conversationContext = params.turn.sessionCtx.agentText ?? params.turn.sessionCtx.BodyForAgent;
        const sanitized = errorContext
            ? renderUserFacingText(text, { errorContext: true, conversationContext, streaming: true })
            : sanitizeUserFacingText(text, { conversationContext, streaming: true });
        return sanitized.trim() ? { text: sanitized, skip: false } : { skip: true };
    };
    const normalizeStreamingText = (payload) => {
        const classified = classifyStreamingPartial(payload);
        if (classified.skip || !classified.text) {
            return classified;
        }
        return sanitizeStreamingText(classified.text, Boolean(payload.isError));
    };
    const startPresentationWhileTyping = async (typingPromise, startPresentation) => {
        let presentationPromise;
        try {
            presentationPromise = startPresentation();
        }
        catch (err) {
            // Typing already started; observe a secondary failure if presentation throws inline.
            void typingPromise.catch(() => undefined);
            throw err;
        }
        const [, result] = await Promise.all([typingPromise, presentationPromise]);
        return result;
    };
    const blockReplyPipeline = params.turn.blockReplyPipeline;
    // One handler owns threading and direct-send dedupe for this fallback cycle.
    const blockReplyHandler = params.turn.opts?.onBlockReply
        ? createBlockReplyDeliveryHandler({
            onBlockReply: params.turn.opts.onBlockReply,
            currentMessageId: params.turn.sessionCtx.MessageSidFull ?? params.turn.sessionCtx.MessageSid,
            replyThreading: params.turn.replyThreading,
            normalizeStreamingText,
            applyReplyToMode: params.turn.applyReplyToMode,
            normalizeMediaPaths: params.replyMediaContext.normalizePayload,
            typingSignals: params.turn.typingSignals,
            reasoningPayloadsEnabled: params.turn.opts?.reasoningPayloadsEnabled,
            commentaryPayloadsEnabled: params.turn.opts?.commentaryPayloadsEnabled,
            blockStreamingEnabled: params.turn.blockStreamingEnabled,
            blockReplyPipeline,
            directlySentBlockKeys: params.directlySentBlockKeys,
            directlySentBlockPayloads: params.directlySentBlockPayloads,
        })
        : undefined;
    return {
        classifyStreamingPartial,
        sanitizeStreamingText,
        normalizeStreamingText,
        startPresentationWhileTyping,
        blockReplyHandler,
    };
}
