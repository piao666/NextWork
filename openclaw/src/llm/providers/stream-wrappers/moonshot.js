import { streamSimple } from "../../stream.js";
import { streamWithPayloadPatch } from "./stream-payload-utils.js";
/** Detects SiliconFlow Pro models that require thinking=null instead of thinking="off". */
export function shouldApplySiliconFlowThinkingOffCompat(params) {
    return (params.provider === "siliconflow" &&
        params.thinkingLevel === "off" &&
        params.modelId.startsWith("Pro/"));
}
/** Wraps Moonshot-compatible requests to rewrite SiliconFlow thinking-off payloads. */
export function createSiliconFlowThinkingWrapper(baseStreamFn) {
    const underlying = baseStreamFn ?? streamSimple;
    return (model, context, options) => streamWithPayloadPatch(underlying, model, context, options, (payloadObj) => {
        // SiliconFlow rejects the string "off" for these models but accepts null.
        if (payloadObj.thinking === "off") {
            payloadObj.thinking = null;
        }
    });
}
