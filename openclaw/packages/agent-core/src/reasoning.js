import { resolveClaudeFable5ModelIdentity, resolveClaudeOpus5ModelIdentity, resolveClaudeSonnet5ModelIdentity, } from "@openclaw/llm-core";
export function resolveAgentReasoningOption(model, thinkingLevel) {
    if (thinkingLevel !== "off") {
        return thinkingLevel;
    }
    const offFallback = model.thinkingLevelMap?.off ??
        ((model.api === "anthropic-messages" || model.api === "bedrock-converse-stream") &&
            resolveClaudeFable5ModelIdentity(model)
            ? "low"
            : undefined);
    switch (offFallback) {
        case "minimal":
        case "low":
        case "medium":
        case "high":
        case "xhigh":
        case "max":
            return offFallback;
        default:
            // Unsupported off keeps transport defaults; native Sonnet/Opus retain their off contract.
            return model.thinkingLevelMap?.off !== null ||
                (model.api === "anthropic-messages" &&
                    (resolveClaudeSonnet5ModelIdentity(model) || resolveClaudeOpus5ModelIdentity(model)))
                ? "off"
                : undefined;
    }
}
