/** Classifies terminal assistant visibility and provider retry eligibility. */
import { asFiniteNumber } from "@openclaw/normalization-core/number-coercion";
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { isSilentReplyPayloadText, SILENT_REPLY_TOKEN } from "../../../auto-reply/tokens.js";
import { isStrictAgenticSupportedProviderModel, stripProviderPrefix, } from "../../execution-contract.js";
import { assessLastAssistantMessage } from "../thinking.js";
export function hasPositiveOutputTokenUsage(message) {
    if (!message || typeof message !== "object") {
        return false;
    }
    const usage = message.usage;
    if (!usage || typeof usage !== "object") {
        return false;
    }
    const output = asFiniteNumber(usage.output);
    return output !== undefined && output > 0;
}
export function isIncompleteTerminalAssistantTurn(params) {
    const stopReason = params.lastAssistant?.stopReason;
    // Tool-use expects a post-tool continuation, so partial visible text completes
    // nothing. Length is different: the output budget ended, no continuation is
    // pending, and any visible text the model did emit is the answer so far. Only
    // a length stop with nothing to show is an incomplete turn.
    return (stopReason === "toolUse" ||
        (stopReason === "length" && !params.hasTerminalOutput && !params.hasAssistantVisibleText));
}
const GEMINI_INCOMPLETE_TURN_PROVIDER_IDS = new Set([
    "google",
    "google-vertex",
    "google-antigravity",
    "google-gemini-cli",
]);
const GEMINI_INCOMPLETE_TURN_MODEL_ID_PATTERN = /^gemini(?:[.-]|$)/;
// Ollama native `/api/chat` can finish with only thinking/internal blocks when constrained.
const OLLAMA_INCOMPLETE_TURN_PROVIDER_ID_PATTERN = /^ollama(?:-|$)/;
export function isOllamaIncompleteTurnProvider(provider) {
    return OLLAMA_INCOMPLETE_TURN_PROVIDER_ID_PATTERN.test(normalizeLowercaseStringOrEmpty(provider ?? ""));
}
// Model APIs eligible for the non-visible turn retry guard.  OpenAI Responses
// family can produce reasoning-only turns where usage.output > 0 but no visible
// text is emitted; without the guard these pass through as successful. (#85364)
const RETRY_GUARD_MODEL_APIS = new Set([
    "openai-completions",
    "anthropic-messages",
    "bedrock-converse-stream",
    "openai-responses",
    "openai-chatgpt-responses",
    "azure-openai-responses",
    "openclaw-openai-responses-transport",
    "openclaw-openai-chatgpt-responses-transport",
    "openclaw-azure-openai-responses-transport",
]);
export function joinAssistantTexts(assistantTexts) {
    return (assistantTexts ?? []).join("\n\n").trim();
}
export function hasOnlySilentAssistantReply(assistantTexts) {
    const nonEmptyTexts = (assistantTexts ?? []).filter((text) => text.trim().length > 0);
    return (nonEmptyTexts.length > 0 &&
        nonEmptyTexts.every((text) => isSilentReplyPayloadText(text, SILENT_REPLY_TOKEN)));
}
export function isReasoningOnlyAssistantTurn(message) {
    if (!message || typeof message !== "object") {
        return false;
    }
    return assessLastAssistantMessage(message) === "incomplete-text";
}
// Unsigned thinking blocks have no cryptographic signature; assessLastAssistantMessage
// returns "incomplete-thinking" for them. Empty content also returns "incomplete-thinking",
// so the content.length > 0 guard is required to distinguish the two cases.
export function isUnsignedThinkingOnlyAssistantTurn(message) {
    if (message == null || typeof message !== "object") {
        return false;
    }
    const content = message.content;
    if (!Array.isArray(content) || content.length === 0) {
        return false;
    }
    return assessLastAssistantMessage(message) === "incomplete-thinking";
}
export function isEmptyResponseAssistantTurn(params) {
    if (params.payloadCount !== 0) {
        return false;
    }
    if (joinAssistantTexts(params.attempt.assistantTexts).length > 0) {
        return false;
    }
    const assistant = params.attempt.currentAttemptAssistant ?? params.attempt.lastAssistant;
    if (!assistant) {
        return true;
    }
    if (assistant.stopReason === "error") {
        return false;
    }
    if (isIncompleteTerminalAssistantTurn({
        hasAssistantVisibleText: false,
        lastAssistant: assistant,
    }) ||
        isReasoningOnlyAssistantTurn(assistant)) {
        return false;
    }
    return true;
}
export function isNonVisibleAssistantTurnEligibleForSilentReply(params) {
    if (isEmptyResponseAssistantTurn(params)) {
        return true;
    }
    if (params.payloadCount !== 0) {
        return false;
    }
    if (joinAssistantTexts(params.attempt.assistantTexts).length > 0) {
        return false;
    }
    const assistant = params.attempt.currentAttemptAssistant ?? params.attempt.lastAssistant;
    if (!assistant || assistant.stopReason === "error") {
        return false;
    }
    if (isIncompleteTerminalAssistantTurn({
        hasAssistantVisibleText: false,
        lastAssistant: assistant,
    })) {
        return false;
    }
    return isReasoningOnlyAssistantTurn(assistant);
}
export function shouldApplyNonVisibleTurnRetryGuard(params) {
    if (params.executionContract === "strict-agentic" ||
        isIncompleteTurnRecoverySupportedProviderModel({
            provider: params.provider,
            modelId: params.modelId,
        })) {
        return true;
    }
    if (RETRY_GUARD_MODEL_APIS.has(normalizeLowercaseStringOrEmpty(params.modelApi ?? ""))) {
        return true;
    }
    // This path uses provider output structure only: no user or assistant prose classification.
    return isOllamaIncompleteTurnProvider(params.provider);
}
function isIncompleteTurnRecoverySupportedProviderModel(params) {
    if (isStrictAgenticSupportedProviderModel({
        provider: params.provider,
        modelId: params.modelId,
    })) {
        return true;
    }
    const provider = normalizeLowercaseStringOrEmpty(params.provider ?? "");
    if (!GEMINI_INCOMPLETE_TURN_PROVIDER_IDS.has(provider)) {
        return false;
    }
    const modelId = typeof params.modelId === "string" ? params.modelId : "";
    return GEMINI_INCOMPLETE_TURN_MODEL_ID_PATTERN.test(stripProviderPrefix(modelId));
}
export function classifyAssistantTurn(params) {
    const assistant = params.attempt.currentAttemptAssistant ?? params.attempt.lastAssistant;
    return {
        assistant,
        visibleText: joinAssistantTexts(params.attempt.assistantTexts),
        onlySilentReply: hasOnlySilentAssistantReply(params.attempt.assistantTexts),
        reasoningOnly: isReasoningOnlyAssistantTurn(assistant),
        unsignedThinkingOnly: isUnsignedThinkingOnlyAssistantTurn(assistant),
        emptyResponse: isEmptyResponseAssistantTurn(params),
        nonVisibleEligibleForSilentReply: isNonVisibleAssistantTurnEligibleForSilentReply(params),
        hasPositiveOutputTokenUsage: hasPositiveOutputTokenUsage(assistant ?? null),
    };
}
