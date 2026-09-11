const inProcessAgentRuntimeIdentities = new WeakMap();
/** Carry authenticated runtime identity without widening plugin dispatch options. */
export function withInProcessAgentRuntimeIdentity(options, identity) {
    if (!identity) {
        return options;
    }
    const carried = { ...options };
    inProcessAgentRuntimeIdentities.set(carried, identity);
    return carried;
}
export function readInProcessAgentRuntimeIdentity(options) {
    return options ? inProcessAgentRuntimeIdentities.get(options) : undefined;
}
