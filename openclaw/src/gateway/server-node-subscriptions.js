// Gateway node subscription manager.
// Maintains bidirectional node/session fanout indexes.
import { serializeEventPayload } from "./node-registry.js";
/** Manages node subscriptions to gateway session events. */
export function createNodeSubscriptionManager() {
    const nodeSubscriptions = new Map();
    const sessionSubscribers = new Map();
    const toPayloadJSON = (payload) => {
        try {
            return serializeEventPayload(payload);
        }
        catch {
            return undefined;
        }
    };
    const settleFanout = async (sends) => {
        // Public gateway callers intentionally fire-and-forget fanout. Settle every
        // sender so one transport failure cannot become an unhandled rejection.
        await Promise.allSettled(sends.map((send) => Promise.resolve().then(send)));
    };
    const subscribe = (nodeId, pairingGeneration, sessionKey) => {
        const normalizedNodeId = nodeId.trim();
        const normalizedPairingGeneration = pairingGeneration.trim();
        const normalizedSessionKey = sessionKey.trim();
        if (!normalizedNodeId || !normalizedPairingGeneration || !normalizedSessionKey) {
            return;
        }
        let nodeEntry = nodeSubscriptions.get(normalizedNodeId);
        if (nodeEntry?.pairingGeneration !== normalizedPairingGeneration) {
            unsubscribeAll(normalizedNodeId);
            nodeEntry = undefined;
        }
        if (!nodeEntry) {
            nodeEntry = {
                pairingGeneration: normalizedPairingGeneration,
                sessionKeys: new Set(),
            };
            nodeSubscriptions.set(normalizedNodeId, nodeEntry);
        }
        if (nodeEntry.sessionKeys.has(normalizedSessionKey)) {
            return;
        }
        nodeEntry.sessionKeys.add(normalizedSessionKey);
        let sessionMap = sessionSubscribers.get(normalizedSessionKey);
        if (!sessionMap) {
            sessionMap = new Map();
            sessionSubscribers.set(normalizedSessionKey, sessionMap);
        }
        sessionMap.set(normalizedNodeId, normalizedPairingGeneration);
    };
    const unsubscribe = (nodeId, pairingGeneration, sessionKey) => {
        const normalizedNodeId = nodeId.trim();
        const normalizedPairingGeneration = pairingGeneration.trim();
        const normalizedSessionKey = sessionKey.trim();
        if (!normalizedNodeId || !normalizedPairingGeneration || !normalizedSessionKey) {
            return;
        }
        const nodeEntry = nodeSubscriptions.get(normalizedNodeId);
        if (nodeEntry?.pairingGeneration !== normalizedPairingGeneration) {
            return;
        }
        nodeEntry.sessionKeys.delete(normalizedSessionKey);
        if (nodeEntry.sessionKeys.size === 0) {
            nodeSubscriptions.delete(normalizedNodeId);
        }
        const sessionMap = sessionSubscribers.get(normalizedSessionKey);
        if (sessionMap?.get(normalizedNodeId) === normalizedPairingGeneration) {
            sessionMap.delete(normalizedNodeId);
        }
        if (sessionMap?.size === 0) {
            sessionSubscribers.delete(normalizedSessionKey);
        }
    };
    function unsubscribeAll(nodeId, pairingGeneration) {
        const normalizedNodeId = nodeId.trim();
        const nodeEntry = nodeSubscriptions.get(normalizedNodeId);
        if (!nodeEntry ||
            (pairingGeneration !== undefined && nodeEntry.pairingGeneration !== pairingGeneration.trim())) {
            return;
        }
        // Remove reverse session indexes before deleting the node index so session
        // fanout cannot retain disconnected node ids.
        for (const sessionKey of nodeEntry.sessionKeys) {
            const sessionMap = sessionSubscribers.get(sessionKey);
            if (sessionMap?.get(normalizedNodeId) === nodeEntry.pairingGeneration) {
                sessionMap.delete(normalizedNodeId);
            }
            if (sessionMap?.size === 0) {
                sessionSubscribers.delete(sessionKey);
            }
        }
        nodeSubscriptions.delete(normalizedNodeId);
    }
    const updatePairingGeneration = (params) => {
        const normalizedNodeId = params.nodeId.trim();
        const previousPairingGeneration = params.previousPairingGeneration.trim();
        const nextPairingGeneration = params.nextPairingGeneration.trim();
        const nodeEntry = nodeSubscriptions.get(normalizedNodeId);
        if (!nodeEntry ||
            !previousPairingGeneration ||
            nodeEntry.pairingGeneration !== previousPairingGeneration) {
            return;
        }
        if (!params.preserveSubscriptions || !nextPairingGeneration) {
            unsubscribeAll(normalizedNodeId, previousPairingGeneration);
            return;
        }
        nodeEntry.pairingGeneration = nextPairingGeneration;
        for (const sessionKey of nodeEntry.sessionKeys) {
            sessionSubscribers.get(sessionKey)?.set(normalizedNodeId, nextPairingGeneration);
        }
    };
    const sendToSession = async (sessionKey, event, payload, sendEvent) => {
        const normalizedSessionKey = sessionKey.trim();
        if (!normalizedSessionKey || !sendEvent) {
            return;
        }
        const subscribers = sessionSubscribers.get(normalizedSessionKey);
        if (!subscribers || subscribers.size === 0) {
            return;
        }
        const payloadJSON = toPayloadJSON(payload);
        if (payloadJSON === undefined) {
            return;
        }
        // Serialize once per event and reuse across all subscribed nodes to keep
        // fanout deterministic and avoid repeated JSON conversion.
        await settleFanout([...subscribers].map(([nodeId, pairingGeneration]) => () => sendEvent({ nodeId, pairingGeneration, event, payloadJSON })));
    };
    const sendToAllSubscribed = async (event, payload, sendEvent) => {
        if (!sendEvent) {
            return;
        }
        const payloadJSON = toPayloadJSON(payload);
        if (payloadJSON === undefined) {
            return;
        }
        await settleFanout([...nodeSubscriptions].map(([nodeId, subscription]) => () => sendEvent({
            nodeId,
            pairingGeneration: subscription.pairingGeneration,
            event,
            payloadJSON,
        })));
    };
    const sendToAllConnected = async (event, payload, listConnected, sendEvent) => {
        if (!sendEvent || !listConnected) {
            return;
        }
        const payloadJSON = toPayloadJSON(payload);
        if (payloadJSON === undefined) {
            return;
        }
        await settleFanout(listConnected().map((node) => () => node.pairingGeneration
            ? sendEvent({
                nodeId: node.nodeId,
                pairingGeneration: node.pairingGeneration,
                event,
                payloadJSON,
            })
            : undefined));
    };
    const clear = () => {
        nodeSubscriptions.clear();
        sessionSubscribers.clear();
    };
    return {
        subscribe,
        unsubscribe,
        unsubscribeAll,
        updatePairingGeneration,
        sendToSession,
        sendToAllSubscribed,
        sendToAllConnected,
        clear,
    };
}
