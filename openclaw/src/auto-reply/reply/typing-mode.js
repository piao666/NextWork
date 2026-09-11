// Normalizes typing indicator modes from config and directives.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { isSilentReplyText, SILENT_REPLY_TOKEN } from "../tokens.js";
/** Group chats default to message-triggered typing to avoid noisy indicators. */
const DEFAULT_GROUP_TYPING_MODE = "message";
/** Resolves the effective typing mode for the current auto-reply turn. */
export function resolveTypingMode({ configured, isGroupChat, wasMentioned, isHeartbeat, typingPolicy, suppressTyping, sourceReplyDeliveryMode, }) {
    if (isHeartbeat ||
        typingPolicy === "heartbeat" ||
        typingPolicy === "system_event" ||
        typingPolicy === "internal_webchat" ||
        suppressTyping) {
        return "never";
    }
    if (configured) {
        return configured;
    }
    if (sourceReplyDeliveryMode === "message_tool_only") {
        return "instant";
    }
    if (!isGroupChat || wasMentioned) {
        return "instant";
    }
    return DEFAULT_GROUP_TYPING_MODE;
}
/** Creates a typing signaler that starts or refreshes typing from stream events. */
export function createTypingSignaler(params) {
    const { typing, mode, isHeartbeat } = params;
    const shouldStartImmediately = mode === "instant";
    const shouldStartOnMessageStart = mode === "message";
    const shouldStartOnText = mode === "message" || mode === "instant";
    const shouldStartOnReasoning = mode === "thinking";
    const disabled = isHeartbeat || mode === "never";
    let hasRenderableText = false;
    const isRenderableText = (text) => {
        const trimmed = normalizeOptionalString(text);
        if (!trimmed) {
            return false;
        }
        return !isSilentReplyText(trimmed, SILENT_REPLY_TOKEN);
    };
    const signalRunStart = async () => {
        if (disabled || !shouldStartImmediately) {
            return;
        }
        await typing.startTypingLoop();
    };
    const signalMessageStart = async () => {
        if (disabled || !shouldStartOnMessageStart) {
            return;
        }
        if (!hasRenderableText) {
            return;
        }
        await typing.startTypingLoop();
    };
    const signalTextDelta = async (text) => {
        if (disabled) {
            return;
        }
        const renderable = isRenderableText(text);
        if (renderable) {
            hasRenderableText = true;
        }
        else if (normalizeOptionalString(text)) {
            return;
        }
        else {
            return;
        }
        if (shouldStartOnText) {
            await typing.startTypingOnText(text);
            return;
        }
        if (shouldStartOnReasoning) {
            if (!typing.isActive()) {
                await typing.startTypingLoop();
            }
            typing.refreshTypingTtl();
        }
    };
    const signalReasoningDelta = async () => {
        if (disabled || !shouldStartOnReasoning) {
            return;
        }
        // Reasoning deltas are the signal to show typing in thinking mode,
        // even before any visible assistant text has arrived.
        await typing.startTypingLoop();
        typing.refreshTypingTtl();
    };
    const signalToolStart = async () => {
        if (disabled) {
            return;
        }
        if (!typing.isActive()) {
            // In message mode, only start typing on tool calls after renderable text
            // has been confirmed.
            if (shouldStartOnMessageStart && !hasRenderableText) {
                return;
            }
            await typing.startTypingLoop();
            typing.refreshTypingTtl();
            return;
        }
        // Keep typing indicator alive during tool execution.
        typing.refreshTypingTtl();
    };
    const signalExecutionActivity = async () => {
        if (disabled) {
            return;
        }
        if (!typing.isActive()) {
            await typing.startTypingLoop();
        }
        typing.refreshTypingTtl();
    };
    return {
        mode,
        shouldStartImmediately,
        shouldStartOnMessageStart,
        shouldStartOnText,
        shouldStartOnReasoning,
        signalRunStart,
        signalMessageStart,
        signalTextDelta,
        signalReasoningDelta,
        signalToolStart,
        signalExecutionActivity,
    };
}
