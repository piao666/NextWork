/** Minimal agent-run result projection shared by setup and diagnostic probes. */
import { isReplyPayloadTerminalContent } from "../auto-reply/reply-payload.js";
import { isSilentReplyPayloadText } from "../auto-reply/tokens.js";
export function extractAgentRunText(result) {
    const visibleText = result.meta?.finalAssistantVisibleText?.trim();
    if (visibleText) {
        return isSilentReplyPayloadText(visibleText) ? undefined : visibleText;
    }
    return (result.payloads
        ?.filter((payload) => payload.visible !== false &&
        payload.isError !== true &&
        isReplyPayloadTerminalContent(payload))
        .map((payload) => payload.text?.trim())
        .filter((text) => Boolean(text) && !isSilentReplyPayloadText(text))
        .join("\n") || undefined);
}
export function extractAgentRunTerminalError(result) {
    const errorPayload = result.payloads?.find((payload) => payload.isError === true)?.text?.trim();
    const livenessState = result.meta?.livenessState?.trim().toLowerCase();
    if (!errorPayload &&
        !result.meta?.error &&
        livenessState !== "blocked" &&
        livenessState !== "abandoned") {
        return undefined;
    }
    return (result.meta?.error?.message?.trim() ||
        errorPayload ||
        (livenessState ? `Inference ended in the ${livenessState} state.` : "Inference failed."));
}
export function agentRunHasVisibleReply(result) {
    return Boolean(extractAgentRunText(result));
}
