import { ErrorCodes, errorShape } from "../../../packages/gateway-protocol/src/index.js";
export function hasActiveAgentRuntimeAuthority(client, context) {
    const identity = client?.internal?.agentRuntimeIdentity;
    const validate = context.validateAgentRuntimeApprovalAuthority;
    // Production dispatch always supplies the validator. Lightweight direct-handler
    // contexts have no live authority owner and therefore no identity to invalidate.
    return !identity || !validate || validate(identity);
}
export function assertActiveAgentRuntimeAuthority(client, context) {
    if (!hasActiveAgentRuntimeAuthority(client, context)) {
        throw new TypeError("agent runtime authority is no longer active");
    }
}
function ensureActiveAgentRuntimeAuthority(params) {
    if (hasActiveAgentRuntimeAuthority(params.client, params.context)) {
        return true;
    }
    params.respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "agent runtime authority is no longer active"));
    return false;
}
export function createAgentRuntimeAuthorityGuard(client, context, respond) {
    const hasActive = () => hasActiveAgentRuntimeAuthority(client, context);
    return {
        commitGuard: client?.internal?.agentRuntimeIdentity && context.validateAgentRuntimeApprovalAuthority
            ? () => assertActiveAgentRuntimeAuthority(client, context)
            : undefined,
        ensureActive: () => ensureActiveAgentRuntimeAuthority({ client, context, respond }),
        handleClosedError(error) {
            if (error instanceof TypeError && !hasActive()) {
                respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, error.message));
                return undefined;
            }
            throw error;
        },
        hasActive,
    };
}
