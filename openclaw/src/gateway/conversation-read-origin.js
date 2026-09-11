import { normalizeConversationReadInvocationOrigin, } from "../channels/plugins/conversation-read-origin.js";
/**
 * Resolves one RPC's requested operator origin. Connection metadata is not an
 * authority signal, and a server-attested agent runtime always stays delegated.
 */
export function resolveGatewayConversationReadOrigin(params) {
    if (params.client?.internal?.agentRuntimeIdentity) {
        return "delegated";
    }
    return normalizeConversationReadInvocationOrigin(params.requestedOrigin);
}
