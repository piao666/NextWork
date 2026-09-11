import { resolveWorkerPlacementSessionTarget } from "./server-worker-placement-session-target.js";
import { resolveDevicePlacementEligibility } from "./worker-environments/device-placement-eligibility.js";
import { resolveWorkerPlacementDestination } from "./worker-environments/placement-destination.js";
export function createGatewayWorkerPlacementMoveDestinationResolver(params) {
    return async (identity, moveTarget) => {
        if (moveTarget.kind === "gateway") {
            return undefined;
        }
        const sessionRuntime = await params.loadSessionRuntime();
        const { config, target, entry } = resolveWorkerPlacementSessionTarget({
            sessionRuntime,
            config: params.getConfig(),
            ...identity,
            errorMessage: `Session ${identity.sessionKey} changed before placement move recovery.`,
        });
        const destination = resolveWorkerPlacementDestination({
            cfg: config,
            ...(moveTarget.kind === "profile"
                ? { profileId: moveTarget.profileId, machineClass: moveTarget.machineClass }
                : { deviceId: moveTarget.deviceId }),
        });
        if (!destination.ok || !destination.value) {
            throw new Error(destination.ok ? "worker move target is missing" : destination.error);
        }
        const runtime = sessionRuntime.resolveWorkerPlacementSessionRuntime({
            cfg: config,
            entry,
            agentId: target.agentId,
            sessionKey: target.canonicalKey,
        });
        const { executionMode, devicePlacement } = sessionRuntime.resolveWorkerPlacementCapabilities(runtime);
        if (!executionMode) {
            throw new Error(`Runtime ${runtime} lacks cloud placement support`);
        }
        if (moveTarget.kind === "profile") {
            if (!params.environments.supportsExecutionMode(moveTarget.profileId, executionMode)) {
                throw new Error(`worker profile ${moveTarget.profileId} does not support ${executionMode} placement; select a compatible worker provider`);
            }
        }
        else {
            const eligibility = await resolveDevicePlacementEligibility({
                environmentService: params.environments,
                deviceId: moveTarget.deviceId,
                runtimeId: runtime,
                requirement: devicePlacement,
                config,
            });
            if (!eligibility.ok) {
                throw new Error(eligibility.error);
            }
        }
        return { executionMode, ...destination.value, ...(devicePlacement ? { devicePlacement } : {}) };
    };
}
