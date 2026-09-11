import { isProtocolRecord } from "./protocol-value-normalization.js";
/** Structured system-agent details carried in gateway error payloads. */
export const SystemAgentErrorDetailCodes = {
    INFERENCE_UNAVAILABLE: "system_agent_inference_unavailable",
    SESSION_INVALIDATED: "system_agent_session_invalidated",
};
export function buildSystemAgentInferenceUnavailableErrorDetails() {
    return { code: SystemAgentErrorDetailCodes.INFERENCE_UNAVAILABLE };
}
export function buildSystemAgentSessionInvalidatedErrorDetails() {
    return { code: SystemAgentErrorDetailCodes.SESSION_INVALIDATED };
}
export function readSystemAgentInferenceUnavailableErrorDetails(details) {
    if (!isProtocolRecord(details)) {
        return undefined;
    }
    const code = details.code;
    return code === SystemAgentErrorDetailCodes.INFERENCE_UNAVAILABLE ? { code } : undefined;
}
export function readSystemAgentSessionInvalidatedErrorDetails(details) {
    if (!isProtocolRecord(details)) {
        return undefined;
    }
    const code = details.code;
    return code === SystemAgentErrorDetailCodes.SESSION_INVALIDATED ? { code } : undefined;
}
