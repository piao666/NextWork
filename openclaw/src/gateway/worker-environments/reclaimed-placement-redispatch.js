import { DEVICE_WORKER_PROVIDER_ID } from "./device-provider-identity.js";
export function createReclaimedPlacementRedispatch(params) {
    return async (placement) => {
        const previousEnvironment = params.environments.get(placement.environmentId);
        if (!previousEnvironment) {
            throw new Error(`Reclaimed worker placement has no environment record: ${placement.environmentId}`);
        }
        let devicePlacement;
        if (previousEnvironment.nodeDeviceId) {
            if (!params.resolveDevicePlacementRequirement) {
                throw new Error("Node-backed redispatch has no authoritative runtime requirement");
            }
            devicePlacement = await params.resolveDevicePlacementRequirement({
                sessionId: placement.sessionId,
                sessionKey: placement.sessionKey,
                agentId: placement.agentId,
                executionMode: placement.executionMode,
            });
        }
        return await params.dispatch({
            sessionId: placement.sessionId,
            sessionKey: placement.sessionKey,
            agentId: placement.agentId,
            profileId: previousEnvironment.profileId,
            executionMode: placement.executionMode,
            ...(devicePlacement ? { devicePlacement } : {}),
            ...(previousEnvironment.providerId === DEVICE_WORKER_PROVIDER_ID &&
                previousEnvironment.nodeDeviceId
                ? { deviceId: previousEnvironment.nodeDeviceId }
                : {}),
            inheritedProfile: {
                providerId: previousEnvironment.providerId,
                profileSnapshot: previousEnvironment.profileSnapshot,
            },
        });
    };
}
