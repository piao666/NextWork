export const EXEC_NO_OUTPUT_PLACEHOLDER = "(no output)";
const EXEC_TIMEOUT_RETRY_GUIDANCE = "The command was terminated, but external side effects may already have completed. Verify the resulting state before retrying. Do not automatically rerun non-idempotent commands. Use a higher timeout only when the command is known to be safe to retry.";
// Irreversible loss leads model-visible output so later head-preserving caps retain it.
export const EXEC_RETENTION_CAP_NOTE = "[earlier output was discarded at the retention cap and cannot be recovered]\n\n";
/** Render command output with a stable placeholder for empty output. */
export function renderExecOutputText(value) {
    return value || EXEC_NO_OUTPUT_PLACEHOLDER;
}
/** Render the authoritative process exit without inventing a successful code. */
export function renderExecExitLabel(exit) {
    if (exit.exitSignal != null) {
        return `signal ${exit.exitSignal}`;
    }
    return typeof exit.exitCode === "number" ? `code ${exit.exitCode}` : "unknown exit code";
}
/** Render the text shown in exec progress updates, including warnings first. */
export function renderExecUpdateText(params) {
    const warningText = params.warnings.length ? `${params.warnings.join("\n")}\n\n` : "";
    return warningText + renderExecOutputText(params.tailText);
}
/** Add retry-safety guidance only for supervisor timeout exits. */
export function appendExecTimeoutRetryGuidance(text, exitReason) {
    if (exitReason !== "overall-timeout" && exitReason !== "no-output-timeout") {
        return text;
    }
    return `${text}\n\n${EXEC_TIMEOUT_RETRY_GUIDANCE}`;
}
