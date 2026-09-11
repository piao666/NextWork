const dispatchExecutionIdentities = new WeakMap();
export function withAgentRunDispatchExecutionIdentity(params, facts) {
    if (!facts) {
        return params;
    }
    const carried = { ...params };
    dispatchExecutionIdentities.set(carried, facts);
    return carried;
}
export function readAgentRunDispatchExecutionIdentity(params) {
    return dispatchExecutionIdentities.get(params);
}
