import { tryResolveLegacyCompatibilityAgentId } from "../config/legacy.default-agent-owner.js";
import { resolvePersistedSessionStoreOwnerForKey } from "../config/sessions/session-store-owner.js";
import { resolveSessionSubscriptionKeys } from "./session-subscription-keys.js";
export function createSessionObserverAudience(params) {
    const messageSubscriberKeys = (sessionKey, agentId) => {
        const canonicalKeys = resolveSessionSubscriptionKeys(sessionKey, agentId);
        if (canonicalKeys[0] === sessionKey) {
            return canonicalKeys;
        }
        const config = params.getConfig();
        const persistedOwner = resolvePersistedSessionStoreOwnerForKey(config, sessionKey);
        const compatibilityAgentId = persistedOwner.kind === "configured"
            ? persistedOwner.agentId
            : tryResolveLegacyCompatibilityAgentId(config);
        return resolveSessionSubscriptionKeys(sessionKey, agentId, compatibilityAgentId);
    };
    const messageRecipients = (sessionKey, agentId) => {
        const recipients = new Set();
        for (const key of messageSubscriberKeys(sessionKey, agentId)) {
            for (const connId of params.subscribers.get(key)) {
                recipients.add(connId);
            }
        }
        return recipients;
    };
    const classify = (sessionKey, agentId) => {
        for (const key of messageSubscriberKeys(sessionKey, agentId)) {
            for (const connId of params.subscribers.get(key)) {
                if (params.isVisible(connId)) {
                    return "direct";
                }
            }
        }
        for (const connId of params.sessionEventSubscribers?.getAll() ?? []) {
            if (params.isVisible(connId)) {
                return "broad";
            }
        }
        return "none";
    };
    return {
        classify,
        deliveryOptions(sessionKey, agentId) {
            return {
                agentId,
                dropIfSlow: true,
                sessionKeys: messageSubscriberKeys(sessionKey, agentId),
                sessionSubscriptionVerified: true,
            };
        },
        recipients(sessionKey, agentId) {
            const recipients = messageRecipients(sessionKey, agentId);
            for (const connId of params.sessionEventSubscribers?.getAll() ?? []) {
                if (params.isVisible(connId)) {
                    recipients.add(connId);
                }
            }
            return recipients;
        },
        criticalRecipients(sessionKey, agentId) {
            const recipients = messageRecipients(sessionKey, agentId);
            // sessions.subscribe is operator.read-gated. Critical fanout drops only
            // Control UI visibility, preserving the existing subscription boundary.
            for (const connId of params.sessionEventSubscribers?.getAll() ?? []) {
                recipients.add(connId);
            }
            return recipients;
        },
    };
}
export function createSessionObserverAudienceLifecycle(params) {
    const reconcileState = (state) => {
        const audience = params.audience.classify(state.sessionKey, state.agentId);
        if (audience === "none") {
            params.suspend(state);
        }
        else if (state.utilityModelRef && audience !== "direct") {
            params.demote(state);
        }
    };
    const reconcileAll = () => {
        // Suspension deletes the current entry; Map iteration keeps later states reachable.
        for (const state of params.states.values()) {
            reconcileState(state);
        }
    };
    const unsubscribe = params.subscribers.onChange((sessionKey) => {
        const state = params.states.get(sessionKey);
        if (state) {
            reconcileState(state);
        }
        else if (sessionKey.toLowerCase() === "global") {
            // Only the legacy bare alias can affect an agent-qualified state indirectly.
            reconcileAll();
        }
    });
    const stateIsCurrent = (state, observedAudience) => params.isCurrent(state) &&
        (observedAudience ?? params.audience.classify(state.sessionKey, state.agentId)) !== "none";
    const modelStateIsCurrent = (state, observedAudience) => Boolean(state.utilityModelRef) &&
        (observedAudience ?? params.audience.classify(state.sessionKey, state.agentId)) === "direct" &&
        params.isCurrent(state) &&
        params.resolveUtilityModelRef(state.agentId) === state.utilityModelRef;
    return { stateIsCurrent, modelStateIsCurrent, reconcileAll, unsubscribe };
}
