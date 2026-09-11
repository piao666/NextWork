// Provides shared replay-policy helpers for provider plugins.
import { resolveClaudeModelIdentity, resolveClaudeOpus5ModelIdentity } from "@openclaw/llm-core";
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { sanitizeGoogleAssistantFirstOrdering } from "../shared/google-turn-ordering.js";
/** @deprecated Provider replay helper; prefer provider-local replay hooks. */
export function buildOpenAICompatibleReplayPolicy(modelApi, options = {}) {
    if (modelApi !== "openai-completions" &&
        modelApi !== "openai-responses" &&
        modelApi !== "openai-chatgpt-responses" &&
        modelApi !== "azure-openai-responses") {
        return undefined;
    }
    const sanitizeToolCallIds = options.sanitizeToolCallIds ?? true;
    const dropReasoningFromHistory = options.dropReasoningFromHistory ?? true;
    const isResponsesFamily = modelApi === "openai-responses" ||
        modelApi === "openai-chatgpt-responses" ||
        modelApi === "azure-openai-responses";
    return {
        ...(sanitizeToolCallIds
            ? {
                sanitizeToolCallIds: true,
                toolCallIdMode: "strict",
                ...(options.duplicateToolCallIdStyle
                    ? { duplicateToolCallIdStyle: options.duplicateToolCallIdStyle }
                    : {}),
            }
            : {}),
        ...(isResponsesFamily ? { allowSyntheticToolResults: true } : {}),
        ...(modelApi === "openai-completions"
            ? {
                applyAssistantFirstOrderingFix: true,
                validateGeminiTurns: true,
                validateAnthropicTurns: true,
            }
            : {
                applyAssistantFirstOrderingFix: false,
                validateGeminiTurns: false,
                validateAnthropicTurns: false,
            }),
        ...(modelApi === "openai-completions" && dropReasoningFromHistory
            ? { dropReasoningFromHistory: true }
            : {}),
    };
}
/** @deprecated Anthropic-family provider replay helper; prefer provider-local replay hooks. */
export function buildStrictAnthropicReplayPolicy(options = {}) {
    const sanitizeToolCallIds = options.sanitizeToolCallIds ?? true;
    return {
        sanitizeMode: "full",
        ...(sanitizeToolCallIds
            ? {
                sanitizeToolCallIds: true,
                toolCallIdMode: "strict",
                ...(options.preserveNativeAnthropicToolUseIds
                    ? { preserveNativeAnthropicToolUseIds: true }
                    : {}),
            }
            : {}),
        preserveSignatures: true,
        repairToolUseResultPairing: true,
        validateAnthropicTurns: true,
        allowSyntheticToolResults: true,
        ...(options.dropThinkingBlocks ? { dropThinkingBlocks: true } : {}),
    };
}
/** @deprecated Anthropic-family provider replay helper; prefer provider-local replay hooks. */
export function shouldDropClaudeThinkingBlocks(modelId, model) {
    const ref = { id: modelId, params: model?.params };
    const canonicalId = resolveClaudeModelIdentity(ref);
    const isClaude = canonicalId.startsWith("claude-") || resolveClaudeOpus5ModelIdentity(ref) !== undefined;
    const preservesThinking = resolveClaudeOpus5ModelIdentity(ref) !== undefined ||
        /(?:^|-)claude-(?:fable-5|mythos-(?:5|preview)|opus-4-(?:5|6|7|8)|sonnet-(?:5|4-6))(?=$|[^a-z0-9])/.test(canonicalId);
    return isClaude && !preservesThinking;
}
/** @deprecated Anthropic-family provider replay helper; prefer provider-local replay hooks. */
export function buildAnthropicReplayPolicyForModel(modelId, model) {
    return buildStrictAnthropicReplayPolicy({
        dropThinkingBlocks: shouldDropClaudeThinkingBlocks(modelId, model),
    });
}
/** @deprecated Anthropic-family provider replay helper; prefer provider-local replay hooks. */
export function buildNativeAnthropicReplayPolicyForModel(modelId, model) {
    return buildStrictAnthropicReplayPolicy({
        dropThinkingBlocks: shouldDropClaudeThinkingBlocks(modelId, model),
        sanitizeToolCallIds: true,
        preserveNativeAnthropicToolUseIds: true,
    });
}
/** @deprecated Provider replay helper; prefer provider-local replay hooks. */
export function buildHybridAnthropicOrOpenAIReplayPolicy(ctx, options = {}) {
    if (ctx.modelApi === "anthropic-messages" || ctx.modelApi === "bedrock-converse-stream") {
        return buildStrictAnthropicReplayPolicy({
            dropThinkingBlocks: options.anthropicModelDropThinkingBlocks &&
                shouldDropClaudeThinkingBlocks(ctx.modelId, ctx.model),
        });
    }
    return buildOpenAICompatibleReplayPolicy(ctx.modelApi, { modelId: ctx.modelId });
}
const GOOGLE_TURN_ORDERING_CUSTOM_TYPE = "google-turn-ordering-bootstrap";
function hasGoogleTurnOrderingMarker(sessionState) {
    return sessionState
        .getCustomEntries()
        .some((entry) => entry.customType === GOOGLE_TURN_ORDERING_CUSTOM_TYPE);
}
function markGoogleTurnOrderingMarker(sessionState) {
    sessionState.appendCustomEntry(GOOGLE_TURN_ORDERING_CUSTOM_TYPE, {
        timestamp: Date.now(),
    });
}
/** @deprecated Google provider replay helper; prefer provider-local replay hooks. */
export function buildGoogleGeminiReplayPolicy() {
    return {
        sanitizeMode: "full",
        sanitizeToolCallIds: true,
        toolCallIdMode: "strict",
        sanitizeThoughtSignatures: {
            allowBase64Only: true,
            includeCamelCase: true,
        },
        repairToolUseResultPairing: true,
        applyAssistantFirstOrderingFix: true,
        validateGeminiTurns: true,
        validateAnthropicTurns: false,
        allowSyntheticToolResults: true,
    };
}
/** @deprecated Google provider replay helper; prefer provider-local replay hooks. */
export function buildPassthroughGeminiSanitizingReplayPolicy(modelId) {
    const normalizedModelId = normalizeLowercaseStringOrEmpty(modelId);
    return {
        applyAssistantFirstOrderingFix: false,
        validateGeminiTurns: false,
        validateAnthropicTurns: false,
        ...(normalizedModelId.includes("gemini")
            ? {
                sanitizeThoughtSignatures: {
                    allowBase64Only: true,
                    includeCamelCase: true,
                },
            }
            : {}),
    };
}
/** @deprecated Google provider replay helper; prefer provider-local replay hooks. */
export function sanitizeGoogleGeminiReplayHistory(ctx) {
    const messages = sanitizeGoogleAssistantFirstOrdering(ctx.messages);
    if (messages !== ctx.messages &&
        ctx.sessionState &&
        !hasGoogleTurnOrderingMarker(ctx.sessionState)) {
        markGoogleTurnOrderingMarker(ctx.sessionState);
    }
    return messages;
}
/** @deprecated Provider replay helper; prefer provider-local replay hooks. */
export function resolveTaggedReasoningOutputMode() {
    return "tagged";
}
