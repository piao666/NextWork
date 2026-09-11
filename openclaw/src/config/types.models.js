import { isStringOption } from "../utils/string-readers.js";
/** Provider API adapter ids accepted by model/provider config and schema generation. */
export const MODEL_APIS = [
    "openai-completions",
    "openai-responses",
    "openai-chatgpt-responses",
    "anthropic-messages",
    "google-generative-ai",
    "google-vertex",
    "github-copilot",
    "bedrock-converse-stream",
    "ollama",
    "azure-openai-responses",
];
/** Thinking/reasoning payload dialects emitted by OpenAI-compatible providers. */
export const MODEL_THINKING_FORMATS = [
    "openai",
    "openrouter",
    "deepseek",
    "together",
    "qwen",
    "qwen-chat-template",
    "zai",
];
/** Runtime guard for config-provided thinking format strings. */
export function isModelThinkingFormat(value) {
    return isStringOption(value, MODEL_THINKING_FORMATS);
}
