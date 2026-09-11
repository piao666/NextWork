import { normalizeRpcAttachmentsToChatAttachments, } from "./attachment-normalize.js";
function resolveOptionalInitialSessionMessage(params) {
    if (typeof params.task === "string" && params.task.trim()) {
        return params.task;
    }
    if (typeof params.message === "string" && params.message.trim()) {
        return params.message;
    }
    return undefined;
}
export function resolveSessionCreateInitialTurn(params) {
    const message = resolveOptionalInitialSessionMessage(params);
    const normalizedAttachments = normalizeRpcAttachmentsToChatAttachments(params.attachments);
    if (params.attachments?.length && !message && normalizedAttachments.length === 0) {
        return null;
    }
    const attachments = normalizedAttachments.length ? normalizedAttachments : undefined;
    return {
        attachments,
        hasInitialTurn: message !== undefined || attachments !== undefined,
        message,
    };
}
export function shouldAttachPendingMessageSeq(params) {
    if (params.cached) {
        return false;
    }
    const status = params.payload && typeof params.payload === "object"
        ? params.payload.status
        : undefined;
    return status === "started";
}
