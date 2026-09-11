import { getPluginRuntimeGatewayRequestScope } from "../plugins/runtime/gateway-request-scope.js";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
import { createWorkerSessionPlacementStore } from "./worker-environments/placement-store.js";
const localPlacementState = resolveGlobalSingleton(Symbol.for("openclaw.localSessionWorkerPlacementContext"), () => ({}), (state) => {
    state.store = undefined;
});
/** Uses the live Gateway owner when present; embedded runtimes share the same lightweight DB. */
export function resolveSessionWorkerPlacementContext(owner) {
    const gatewayContext = getPluginRuntimeGatewayRequestScope()?.context ?? owner;
    if (gatewayContext?.workerSessionPlacementService) {
        return gatewayContext;
    }
    localPlacementState.store ??= createWorkerSessionPlacementStore();
    return { workerSessionPlacementService: localPlacementState.store };
}
