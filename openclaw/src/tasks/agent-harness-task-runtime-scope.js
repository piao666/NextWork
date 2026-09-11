import { bindGatewayContextResolver } from "../plugins/runtime/gateway-request-scope.js";
import { normalizeDeliveryContext } from "../utils/delivery-context.shared.js";
const scopeRegistryKey = Symbol.for("openclaw.agentHarnessTaskRuntimeScope.registry");
function getScopeRegistry() {
    const globalState = globalThis;
    globalState[scopeRegistryKey] ??= {
        hostIssuedScopes: new WeakSet(),
    };
    return globalState[scopeRegistryKey];
}
/** Creates a host-issued task runtime scope for agent harness task execution. */
export function createAgentHarnessTaskRuntimeScope(params) {
    const requesterSessionKey = params.requesterSessionKey.trim();
    if (!requesterSessionKey) {
        throw new Error("Agent harness task runtime scope requires requesterSessionKey");
    }
    const requesterOrigin = normalizeDeliveryContext(params.requesterOrigin);
    const scope = {
        requesterSessionKey,
        ...(requesterOrigin ? { requesterOrigin } : {}),
    };
    getScopeRegistry().hostIssuedScopes.add(scope);
    bindGatewayContextResolver(scope, params.gatewayContextResolver);
    return scope;
}
export function assertAgentHarnessTaskRuntimeScope(scope) {
    if (!getScopeRegistry().hostIssuedScopes.has(scope)) {
        throw new Error("Agent harness task runtime requires a host-issued scope");
    }
    return scope;
}
