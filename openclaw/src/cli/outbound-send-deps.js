import { createOutboundSendDepsFromCliSource } from "./outbound-send-mapping.js";
/** Convert the broad CLI dependency bundle into the narrow outbound-send dependency shape. */
export function createOutboundSendDeps(deps) {
    return createOutboundSendDepsFromCliSource(deps);
}
