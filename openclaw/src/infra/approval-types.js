function deriveApprovalRequestKind(request) {
    const isExec = "command" in request.request;
    const isPlugin = "title" in request.request && "description" in request.request;
    if (isExec === isPlugin) {
        throw new Error("approval request payload does not identify exactly one owner");
    }
    return isExec ? "exec" : "plugin";
}
function isExecApprovalRequest(request) {
    return deriveApprovalRequestKind(request) === "exec";
}
function hasExecApprovalKind(request) {
    return request.approvalKind === "exec";
}
function hasPluginApprovalKind(request) {
    return request.approvalKind === "plugin";
}
export function normalizeApprovalRequest(request) {
    if (isExecApprovalRequest(request)) {
        if (hasExecApprovalKind(request)) {
            return request;
        }
        return { ...request, approvalKind: "exec" };
    }
    if (hasPluginApprovalKind(request)) {
        return request;
    }
    return { ...request, approvalKind: "plugin" };
}
/** Resolve approval ownership from the typed request payload, never from id spelling. */
export function resolveApprovalRequestKind(request) {
    return deriveApprovalRequestKind(request);
}
