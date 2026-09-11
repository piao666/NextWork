const parentExecutionIdentities = new WeakMap();
/** Carry exact parent provenance without adding it to public spawn context types. */
export function withParentExecutionIdentity(context, token) {
    if (!token) {
        return context;
    }
    const carried = { ...context };
    parentExecutionIdentities.set(carried, token);
    return carried;
}
export function readParentExecutionIdentity(context) {
    return parentExecutionIdentities.get(context);
}
