import { isRecord } from "@openclaw/normalization-core/record-coerce";
const NO_MODEL_CONTENT_CAPTURE = Object.freeze({
    inputMessages: false,
    outputMessages: false,
    toolInputs: false,
    toolOutputs: false,
    systemPrompt: false,
    toolDefinitions: false,
    anyModelContent: false,
});
// Clone captured content so private diagnostic payloads never alias live runtime
// objects (tool params/results, model messages) that callers keep mutating.
export function cloneDiagnosticContentValue(value) {
    try {
        return structuredClone(value);
    }
    catch {
        try {
            const serialized = JSON.stringify(value);
            return serialized === undefined ? null : JSON.parse(serialized);
        }
        catch {
            return String(value);
        }
    }
}
function withDerivedFields(policy) {
    return {
        ...policy,
        anyModelContent: policy.inputMessages ||
            policy.outputMessages ||
            policy.systemPrompt ||
            policy.toolDefinitions,
    };
}
/** Resolves model-content diagnostic capture from config, defaulting to no content capture. */
export function resolveDiagnosticModelContentCapturePolicy(config) {
    if (!isRecord(config)) {
        return NO_MODEL_CONTENT_CAPTURE;
    }
    const diagnostics = config.diagnostics;
    if (!isRecord(diagnostics) || diagnostics.enabled === false) {
        return NO_MODEL_CONTENT_CAPTURE;
    }
    const otel = diagnostics.otel;
    if (!isRecord(otel) || otel.enabled !== true || otel.traces === false) {
        return NO_MODEL_CONTENT_CAPTURE;
    }
    const captureContent = otel.captureContent;
    if (captureContent === true) {
        return withDerivedFields({
            inputMessages: true,
            outputMessages: true,
            toolInputs: true,
            toolOutputs: true,
            systemPrompt: false,
            toolDefinitions: true,
        });
    }
    return NO_MODEL_CONTENT_CAPTURE;
}
