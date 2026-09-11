import { AsyncLocalStorage } from "node:async_hooks";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
const APPROVAL_GATEWAY_RUNTIME_SCOPE_KEY = Symbol.for("openclaw.approvalGatewayRuntimeScope");
const approvalGatewayRuntimeScope = resolveGlobalSingleton(APPROVAL_GATEWAY_RUNTIME_SCOPE_KEY, () => new AsyncLocalStorage());
/** Runs one channel account task with its owning Gateway approval principal. */
export function withGatewayNativeApprovalRuntime(runtime, run) {
    return runtime ? approvalGatewayRuntimeScope.run(runtime, run) : run();
}
/** Returns the Gateway approval principal for the current channel account task. */
export function getGatewayNativeApprovalRuntime() {
    return approvalGatewayRuntimeScope.getStore();
}
