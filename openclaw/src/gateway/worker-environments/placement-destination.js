import { err, ok } from "@openclaw/normalization-core/result";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { DEVICE_WORKER_PROVIDER_ID } from "./device-provider-identity.js";
export function resolveWorkerPlacementDestination(params) {
    const profileId = normalizeOptionalString(params.profileId);
    if (profileId) {
        if (!Object.hasOwn(params.cfg.cloudWorkers?.profiles ?? {}, profileId)) {
            return err(`cloud worker profile is not configured: ${profileId}`);
        }
        const machineClass = normalizeOptionalString(params.machineClass);
        if (params.machineClass !== undefined && !machineClass) {
            return err("cloud worker machine class must be non-empty");
        }
        return ok({ profileId, ...(machineClass ? { machineClass } : {}) });
    }
    const deviceId = normalizeOptionalString(params.deviceId);
    if (!deviceId) {
        return ok(undefined);
    }
    return ok({
        profileId: `device:${deviceId}`,
        deviceId,
        inheritedProfile: {
            providerId: DEVICE_WORKER_PROVIDER_ID,
            profileSnapshot: { install: "bundle", settings: { device: deviceId } },
        },
    });
}
