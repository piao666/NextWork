import { GATEWAY_CLIENT_CAPS, hasGatewayClientCap, } from "../../../packages/gateway-protocol/src/client-info.js";
import { transferGatewayLocalUserIngress } from "../local-user-ingress.js";
/** Captures the transport identity without rebuilding its trusted metadata. */
export function captureAgentTurnPrincipal(client) {
    if (!client) {
        return null;
    }
    const principal = {
        authenticatedUserId: client.authenticatedUserId,
        authenticatedUserProfile: client.authenticatedUserProfile,
        connId: client.connId,
        connect: client.connect,
        internal: client.internal,
        isDeviceTokenAuth: client.isDeviceTokenAuth,
    };
    transferGatewayLocalUserIngress(client, principal);
    return principal;
}
/** Preserve capability-gated tool-event observation across agent turn entry paths. */
export function resolveAgentTurnRunObserver(params) {
    const connId = params.principal?.connId;
    return connId &&
        hasGatewayClientCap(params.principal?.connect?.caps, GATEWAY_CLIENT_CAPS.TOOL_EVENTS)
        ? (runId) => params.registerToolEventRecipient(runId, connId)
        : undefined;
}
