import { fullContextToolPayloadRedactionState } from "./redact-internal-state.js";
export function isFullContextToolPayloadRedaction(loggingConfig) {
    return fullContextToolPayloadRedactionState.isMarked(loggingConfig);
}
