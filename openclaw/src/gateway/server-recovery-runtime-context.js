let activeRuntime;
/** Registers the recovery principal owned by the latest process-global Gateway instance. */
export function registerGatewayRecoveryRuntime(runtime) {
    const owner = Symbol("gateway-recovery-runtime");
    activeRuntime = { owner, runtime };
    let released = false;
    return () => {
        if (released) {
            return;
        }
        released = true;
        // An older Gateway may finish closing after its replacement has registered.
        // Never let that stale close clear the replacement's recovery authority.
        if (activeRuntime?.owner === owner) {
            activeRuntime = undefined;
        }
    };
}
export function getGatewayRecoveryRuntime() {
    return activeRuntime?.runtime;
}
/** Dispatches detached Gateway lifecycle work through the active instance principal. */
export async function dispatchGatewayLifecycleMethod(method, params, options = {}) {
    const agentParams = params; // SAFETY: the bound facade validates the payload.
    const { resolveGatewayContext, timeoutMs, ...dispatchOptions } = options;
    // Retained owner bindings must never fall through to a replacement Gateway.
    const runtime = resolveGatewayContext
        ? resolveGatewayContext()?.recoveryRuntime
        : getGatewayRecoveryRuntime();
    if (!runtime) {
        throw new Error(`Gateway instance lifecycle dispatch unavailable for ${method}`);
    }
    return await runtime.dispatchAgent(agentParams, timeoutMs, dispatchOptions);
}
