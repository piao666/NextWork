// Binds delegated chat state to its requesting agent session.
export function resolveSystemAgentDelegationKey(delegation) {
    return delegation
        ? JSON.stringify([delegation.agentId ?? null, delegation.sessionKey ?? null])
        : undefined;
}
