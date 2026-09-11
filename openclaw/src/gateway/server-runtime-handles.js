import { MEDIA_CLEANUP_STOP_TIMEOUT_MS, waitForMediaCleanupDrains, } from "./server-media-cleanup-lifecycle.js";
import { createNoopHeartbeatRunner } from "./server-runtime-service-shared.js";
/** Creates gateway mutable state with inert handles that are safe to stop before startup finishes. */
export function createGatewayServerMutableState() {
    return {
        bonjourStop: null,
        maintenance: null,
        stopMediaCleanup: () => waitForMediaCleanupDrains({ timeoutMs: MEDIA_CLEANUP_STOP_TIMEOUT_MS }),
        heartbeatRunner: createNoopHeartbeatRunner(),
        stopOutboundDeliveryRecovery: async () => { },
        stopGatewayUpdateCheck: () => { },
        tailscaleCleanup: null,
        postReadySidecars: [],
        gatewayLifetimeSidecars: [],
        skillsRefreshTimer: null,
        skillsRefreshDelayMs: 30000,
        skillsChangeUnsub: async () => { },
        channelHealthMonitor: null,
        configReloader: {
            stop: async () => { },
            notifyPluginMetadataChanged: () => { },
        },
        agentUnsub: null,
        heartbeatUnsub: null,
        transcriptUnsub: null,
        lifecycleUnsub: null,
        taskUnsub: null,
    };
}
