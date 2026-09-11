import { sleep } from "../../utils.js";
import { inspectGatewayPortHealth, resolveGatewayRestartProbeAuth, } from "./restart-health-probe.js";
import { DEFAULT_RESTART_HEALTH_ATTEMPTS, DEFAULT_RESTART_HEALTH_DELAY_MS, } from "./restart-health.constants.js";
import { waitForGatewayLockReplacement } from "./restart-lock-replacement.js";
export async function waitForGatewayHealthyListener(params) {
    const attempts = params.attempts ?? DEFAULT_RESTART_HEALTH_ATTEMPTS;
    const delayMs = params.delayMs ?? DEFAULT_RESTART_HEALTH_DELAY_MS;
    const previousLockIdentity = params.previousLockIdentity;
    const probeAuth = await resolveGatewayRestartProbeAuth(undefined).catch(() => undefined);
    let snapshot = previousLockIdentity
        ? {
            portUsage: {
                port: params.port,
                status: "unknown",
                listeners: [],
                hints: [],
                errors: [
                    `Previous gateway lock owner ${previousLockIdentity.ownerId ?? previousLockIdentity.pid} is still active.`,
                ],
            },
            healthy: false,
        }
        : await inspectGatewayPortHealth({
            port: params.port,
            auth: probeAuth,
        });
    let attempt = 0;
    let expectedListenerPid;
    if (previousLockIdentity) {
        const replacement = await waitForGatewayLockReplacement({
            previousLockIdentity,
            attempts,
            delayMs,
            waitIndefinitelyForPreviousOwner: params.waitIndefinitelyForPreviousOwner === true,
        });
        if (replacement.status === "timeout") {
            return snapshot;
        }
        attempt = replacement.attemptsUsed;
        expectedListenerPid = replacement.lockIdentity.pid;
        snapshot = await inspectGatewayPortHealth({
            port: params.port,
            auth: probeAuth,
            expectedListenerPid,
        });
    }
    if (snapshot.healthy) {
        return snapshot;
    }
    while (attempt < attempts) {
        attempt += 1;
        await sleep(delayMs);
        snapshot = await inspectGatewayPortHealth({
            port: params.port,
            auth: probeAuth,
            expectedListenerPid,
        });
        if (snapshot.healthy) {
            return snapshot;
        }
    }
    return snapshot;
}
