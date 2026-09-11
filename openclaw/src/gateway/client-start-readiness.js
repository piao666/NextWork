import { startGatewayClientWithReadinessWait } from "../../packages/gateway-client/src/readiness.js";
import { waitForEventLoopReady } from "./event-loop-ready.js";
// Server-side gateway clients wait for the event loop readiness probe before
// starting so connect attempts do not race immediately after process startup.
/** Starts a gateway client once the shared event-loop readiness check passes. */
export function startGatewayClientWhenEventLoopReady(client, options = {}) {
    return startGatewayClientWithReadinessWait(waitForEventLoopReady, client, options);
}
