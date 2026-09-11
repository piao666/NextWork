import { buildOpenAICompletionsParams as buildOpenAICompletionsParamsImpl } from "@openclaw/ai/transports";
import "./ai-transport-runtime-host.js";
export { createOpenAIResponsesTransportStreamFn } from "@openclaw/ai/transports";
// Keep this SDK-exported declaration anchored to the long-lived facade while the
// completions implementation remains independently owned.
export function buildOpenAICompletionsParams(model, context, options) {
    return buildOpenAICompletionsParamsImpl(model, context, options);
}
