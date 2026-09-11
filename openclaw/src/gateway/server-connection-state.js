import { createEventWebPushDelivery } from "./event-web-push.js";
import { createPresenceRecipientProjection } from "./presence-projection.js";
import { createGatewayBroadcaster } from "./server-broadcast.js";
import { createChatRunState, createSessionEventSubscriberRegistry, createSessionMessageSubscriberRegistry, } from "./server-chat-state.js";
import { GatewayClientRegistry } from "./server/client-registry.js";
import { canReceiveSessionEvent } from "./session-sharing.js";
/** Creates transport-independent connection, subscription, and run state. */
export function createGatewayConnectionState(params) {
    const loadRuntimeConfig = params.getRuntimeConfig ?? (() => params.cfg);
    const clients = new GatewayClientRegistry();
    // Detached RPC dispatch can resume after close cleanup, so connection-owned
    // producers must validate against the live transport owner before mutation.
    const isConnectionActive = (connId) => {
        const client = clients.getByConnectionId(connId);
        return Boolean(client && !client.invalidated);
    };
    const sessionEventSubscribers = createSessionEventSubscriberRegistry(isConnectionActive);
    const sessionMessageSubscribers = createSessionMessageSubscriberRegistry(isConnectionActive);
    const eventWebPush = createEventWebPushDelivery({ getRuntimeConfig: loadRuntimeConfig });
    const gatewayBroadcaster = createGatewayBroadcaster({
        clients,
        preparePresenceProjection: (presence) => createPresenceRecipientProjection({ cfg: loadRuntimeConfig(), presence }),
        sessionMessageSubscribers,
        canReceiveSessionEvent: (client, sessionKeys, agentId, event, payload) => canReceiveSessionEvent({
            cfg: loadRuntimeConfig(),
            client,
            sessionKeys,
            agentId,
            event,
            payload,
        }),
        onBroadcast: (event, payload, opts) => eventWebPush.handleEvent(event, payload, opts),
    });
    const agentRunSeq = new Map();
    const dedupe = new Map();
    const chatRunState = createChatRunState();
    const chatRunRegistry = chatRunState.registry;
    const addChatRun = chatRunRegistry.add;
    const removeChatRun = chatRunRegistry.remove;
    const chatAbortControllers = new Map();
    const chatQueuedTurns = new Map();
    const toolEventRecipients = chatRunState.toolEventRecipients;
    return {
        clients,
        isConnectionActive,
        ...gatewayBroadcaster,
        agentRunSeq,
        dedupe,
        chatRunState,
        addChatRun,
        removeChatRun,
        chatAbortControllers,
        chatQueuedTurns,
        toolEventRecipients,
        sessionEventSubscribers,
        sessionMessageSubscribers,
    };
}
