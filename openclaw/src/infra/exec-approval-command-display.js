// Resolves sanitized command/preview text for exec approval prompts.
import { sanitizeExecApprovalDisplayText } from "./exec-approval-text-sanitize.js";
function normalizePreview(commandText, commandPreview) {
    const previewRaw = commandPreview?.trim() ?? "";
    if (!previewRaw) {
        return null;
    }
    const preview = sanitizeExecApprovalDisplayText(previewRaw);
    if (preview === commandText) {
        return null;
    }
    return preview;
}
/** Resolves sanitized command and preview text for exec approval prompts. */
export function resolveExecApprovalCommandDisplay(request) {
    const commandTextSource = request.command ||
        (request.host === "node" && request.systemRunPlan ? request.systemRunPlan.commandText : "");
    const commandText = sanitizeExecApprovalDisplayText(commandTextSource);
    const previewSource = request.commandPreview ??
        (request.host === "node" ? (request.systemRunPlan?.commandPreview ?? null) : null);
    return {
        commandText,
        commandPreview: normalizePreview(commandText, previewSource),
    };
}
