export function isForwardedNodeInvokeApprovalAuthorityActive(params) {
    const authority = params.authority;
    return (!authority ||
        params.manager?.projectDecisionIfActive(authority.recordId, authority.decision) ===
            authority.decision);
}
export function resolveNodeInvokeRuntimeAuthorityError(params) {
    const callerIdentity = params.client?.internal?.agentRuntimeIdentity;
    if (callerIdentity &&
        params.context.validateAgentRuntimeApprovalAuthority?.(callerIdentity) !== true) {
        return "agent runtime approval authority closed before node dispatch";
    }
    if (!isForwardedNodeInvokeApprovalAuthorityActive({
        manager: params.context.execApprovalManager,
        authority: params.approvalAuthority,
    })) {
        return "approved runtime authority closed before node dispatch";
    }
    return undefined;
}
