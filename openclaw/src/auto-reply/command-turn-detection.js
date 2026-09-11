/** Fallback command-turn detection for mixed native/text channel metadata. */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { isControlCommandMessage } from "./command-detection.js";
import { isExplicitCommandTurn, resolveCommandBody, resolveCommandTurnContext, } from "./command-turn-context.js";
function resolveVisibleMessageBody(input) {
    if (typeof input.rawText === "string") {
        return input.rawText;
    }
    return normalizeOptionalString(input.RawBody) ?? normalizeOptionalString(input.Body);
}
function resolveStructuredNormalFallbackBody(input) {
    const visibleBody = resolveVisibleMessageBody(input);
    if (!/^[!/]/.test(visibleBody ?? "")) {
        return undefined;
    }
    // Structured normal turns may carry a command-only body hidden from the visible message text.
    return resolveCommandBody(input) ?? visibleBody;
}
function hasCommandSourceMetadata(input) {
    return (input.CommandSource === "native" ||
        input.CommandSource === "text" ||
        input.CommandSource === "message");
}
/** Returns true when inbound metadata or command text identifies an explicit command turn. */
export function isExplicitCommandTurnContext(input, cfg) {
    if (isExplicitCommandTurn(resolveCommandTurnContext(input))) {
        return true;
    }
    if (input.CommandSource === "native" || input.CommandSource === "text") {
        return false;
    }
    const fallbackBody = input.CommandTurn !== undefined || hasCommandSourceMetadata(input)
        ? resolveStructuredNormalFallbackBody(input)
        : resolveCommandBody(input);
    return (input.CommandAuthorized === true &&
        isControlCommandMessage(fallbackBody, cfg, {
            botUsername: normalizeOptionalString(input.BotUsername),
        }));
}
