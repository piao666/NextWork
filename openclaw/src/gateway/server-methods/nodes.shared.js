import { ErrorCodes, errorShape } from "../../../packages/gateway-protocol/src/index.js";
import { isNodePairingGenerationCurrent, } from "../../infra/device-pairing-node-state.js";
import { isNodeWakeLifecycleCurrent } from "../node-wake-state.js";
export function respondPairingChanged(respond) {
    respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, "node pairing changed while invocation was active", {
        retryable: true,
        details: { code: "PAIRING_CHANGED" },
    }));
}
export async function isNodePairingWorkCurrent(params) {
    if (!isNodeWakeLifecycleCurrent(params.nodeId, params.lifecycle, params.generation.key)) {
        return false;
    }
    if (!(await isNodePairingGenerationCurrent(params.generation))) {
        return false;
    }
    // Pairing mutation owners invalidate the lifecycle after persistence. Check
    // it again because the keyed generation lookup may yield before side effects.
    return isNodeWakeLifecycleCurrent(params.nodeId, params.lifecycle, params.generation.key);
}
export async function isNodePushAttemptCurrent(params) {
    return params.generation
        ? isNodePairingWorkCurrent({
            nodeId: params.nodeId,
            generation: params.generation,
            lifecycle: params.lifecycle,
        })
        : isNodeWakeLifecycleCurrent(params.nodeId, params.lifecycle);
}
export function resolveDispatchableNodeSession(session) {
    return session?.client?.invalidated === true ? undefined : session;
}
