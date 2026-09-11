export const GATEWAY_NATIVE_APPROVAL_METHODS = [
    "approval.resolve",
    "exec.approval.get",
    "exec.approval.list",
    "exec.approval.resolve",
    "plugin.approval.list",
    "plugin.approval.resolve",
];
const gatewayNativeApprovalMethods = new Set(GATEWAY_NATIVE_APPROVAL_METHODS);
export function isGatewayNativeApprovalMethod(method) {
    return gatewayNativeApprovalMethods.has(method);
}
