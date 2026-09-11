const EXECUTION_IDENTITY_SPAWN_FACTS = Symbol("executionIdentitySpawnFacts");
/** Attach authenticated spawn facts without widening the public AgentCommandOpts contract. */
export function withAgentCommandExecutionIdentitySpawnFacts(opts, facts) {
    if (!facts) {
        return opts;
    }
    const carried = { ...opts, [EXECUTION_IDENTITY_SPAWN_FACTS]: facts };
    return carried;
}
export function readAgentCommandExecutionIdentitySpawnFacts(opts) {
    return opts[EXECUTION_IDENTITY_SPAWN_FACTS];
}
export function withoutAgentCommandExecutionIdentitySpawnFacts(opts) {
    return { ...opts, [EXECUTION_IDENTITY_SPAWN_FACTS]: undefined };
}
