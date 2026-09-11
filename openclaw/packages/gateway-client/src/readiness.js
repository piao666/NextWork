import { waitForEventLoopReady, } from "./event-loop-ready.js";
import { resolveConnectChallengeTimeoutMs } from "./timeouts.js";
function resolveGatewayClientStartReadinessTimeoutMs(options = {}) {
    if (typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs)) {
        return options.timeoutMs;
    }
    const clientOptions = options.clientOptions ?? {};
    return resolveConnectChallengeTimeoutMs(clientOptions.connectChallengeTimeoutMs, {
        env: clientOptions.env,
        configuredTimeoutMs: clientOptions.preauthHandshakeTimeoutMs,
    });
}
/** Starts a gateway client only after the supplied readiness probe succeeds. */
export async function startGatewayClientWithReadinessWait(waitForReady, client, options = {}) {
    const readiness = await waitForReady({
        maxWaitMs: resolveGatewayClientStartReadinessTimeoutMs(options),
        signal: options.signal,
    });
    if (readiness.ready && !readiness.aborted && options.signal?.aborted !== true) {
        client.start();
    }
    return readiness;
}
/** Starts a gateway client after the default event-loop readiness probe succeeds. */
export async function startGatewayClientWhenEventLoopReady(client, options = {}) {
    return startGatewayClientWithReadinessWait(waitForEventLoopReady, client, options);
}
