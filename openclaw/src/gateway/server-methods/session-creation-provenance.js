export function resolveOperatorSessionCreation(client, options = {}) {
    if (options.allowTrustedHint && client?.internal?.sessionCreation) {
        return client.internal.sessionCreation;
    }
    const agentRuntimeIdentity = client?.internal?.agentRuntimeIdentity;
    if (options.allowTrustedHint && agentRuntimeIdentity?.sessionSpawnContext) {
        return {
            via: "spawn",
            actor: { type: "agent", id: agentRuntimeIdentity.agentId },
            requesterSessionKey: agentRuntimeIdentity.sessionKey,
            ...(agentRuntimeIdentity.sessionSpawnContext.completionOwnerSessionKey
                ? {
                    completionOwnerSessionKey: agentRuntimeIdentity.sessionSpawnContext.completionOwnerSessionKey,
                }
                : {}),
            inheritedToolPolicy: agentRuntimeIdentity.sessionSpawnContext.inheritedToolPolicy,
        };
    }
    const profileId = client?.authenticatedUserProfile?.profileId;
    // Profile linking can canonicalize this id after connection attach, so session
    // ownership follows the live trusted profile while audit keeps its frozen facts.
    return {
        via: "operator",
        ...(profileId
            ? { actor: { type: "human", source: "profile", id: profileId } }
            : {}),
    };
}
export function resolveAgentRunSessionCreation(client) {
    const actor = resolveOperatorSessionCreation(client).actor;
    return { via: "run", ...(actor ? { actor } : {}) };
}
