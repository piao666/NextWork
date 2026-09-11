import { buildSystemRunApprovalBinding, missingSystemRunApprovalBinding, matchSystemRunApprovalBinding, } from "../infra/system-run-approval-binding.js";
function requestMismatch() {
    return {
        ok: false,
        code: "APPROVAL_REQUEST_MISMATCH",
        message: "approval id does not match request",
    };
}
export { toSystemRunApprovalMismatchError } from "../infra/system-run-approval-binding.js";
/** Evaluates whether a node system.run request matches the stored approval binding. */
export function evaluateSystemRunApprovalMatch(params) {
    if (params.request.host !== "node") {
        return requestMismatch();
    }
    const actualBinding = buildSystemRunApprovalBinding({
        argv: params.argv,
        cwd: params.binding.cwd,
        agentId: params.binding.agentId,
        sessionKey: params.binding.sessionKey,
        env: params.binding.env,
    });
    const expectedBinding = params.request.systemRunBinding;
    if (!expectedBinding) {
        return missingSystemRunApprovalBinding({
            actualEnvKeys: actualBinding.envKeys,
        });
    }
    return matchSystemRunApprovalBinding({
        expected: expectedBinding,
        actual: actualBinding.binding,
        actualEnvKeys: actualBinding.envKeys,
    });
}
