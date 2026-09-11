import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
/** Track the run's last tool failure until the same tool succeeds. */
export function createToolErrorState() {
    let lastToolError;
    const terminalState = () => (lastToolError ? { lastToolError } : {});
    return {
        recordFailure(failure) {
            lastToolError = failure;
            return terminalState();
        },
        recordSuccess(toolName) {
            if (lastToolError &&
                normalizeLowercaseStringOrEmpty(lastToolError.toolName) ===
                    normalizeLowercaseStringOrEmpty(toolName)) {
                lastToolError = undefined;
            }
            return terminalState();
        },
    };
}
