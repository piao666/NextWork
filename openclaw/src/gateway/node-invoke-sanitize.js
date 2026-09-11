import { sanitizeSystemRunParamsForForwarding } from "./node-invoke-system-run-approval.js";
// Node invoke forwarding sanitizes command-specific payloads before they leave
// the gateway. system.run carries approval bindings and therefore needs special
// handling; other commands pass through unchanged.
/** Sanitizes node.invoke params before forwarding them to a connected node. */
export function sanitizeNodeInvokeParamsForForwarding(opts) {
    if (opts.command === "system.run") {
        return sanitizeSystemRunParamsForForwarding({
            nodeId: opts.nodeId,
            rawParams: opts.rawParams,
            client: opts.client,
            execApprovalManager: opts.execApprovalManager,
        });
    }
    return { ok: true, params: opts.rawParams };
}
