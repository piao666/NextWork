import { reconcileDeviceWorker } from "./worker-environments/device-provider.js";
export async function reconcileRevokedDeviceWorker(context, deviceId) {
    const environmentIds = await reconcileDeviceWorker(context.workerEnvironmentService, deviceId);
    for (const environmentId of environmentIds) {
        try {
            await context.workerPlacementDispatchService?.reconcileActive?.(environmentId);
        }
        catch {
            context.logGateway.warn(`device worker placement reconciliation failed device=${deviceId} environment=${environmentId}`);
        }
    }
}
