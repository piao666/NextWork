import { createHash } from "node:crypto";
import { hasEffectivePairedDeviceRole } from "../../infra/device-pairing.js";
import { formatNodeRunnerUpdateRequired, } from "../../infra/node-runner-inventory.js";
import { WorkerProviderError, } from "../../plugins/types.js";
import { DEVICE_WORKER_PROVIDER_ID } from "./device-provider-identity.js";
import { createNodeWorkerLaunchAdapter } from "./node-launch-adapter.js";
export { DEVICE_WORKER_PROVIDER_ID } from "./device-provider-identity.js";
const DEVICE_WORKER_DORMANCY_MS = 14 * 24 * 60 * 60 * 1000;
const DEVICE_WORKER_AVAILABILITY = new WeakMap();
const DEVICE_WORKER_RECONCILIATION = new WeakMap();
export function bindDeviceWorkerAvailability(service, resolveAvailability) {
    DEVICE_WORKER_AVAILABILITY.set(service, resolveAvailability);
}
export async function resolveDeviceWorkerAvailability(service, deviceId) {
    const resolveAvailability = service ? DEVICE_WORKER_AVAILABILITY.get(service) : undefined;
    return resolveAvailability ? await resolveAvailability(deviceId) : { available: false };
}
export function deviceUnavailableText(deviceId, availability) {
    if (availability.issue) {
        return formatNodeRunnerUpdateRequired(deviceId, availability.issue);
    }
    switch (availability.unavailableReason) {
        case "unpaired":
            return `device worker is not a paired node host: ${deviceId}`;
        case "disconnected":
            return `device worker node is not connected: ${deviceId}; reconnect it before retrying`;
        case "hosting-unavailable":
            return `device node ${deviceId} is connected but cannot host sessions; enable session hosting (nodeHost.workerRuns.enabled), update the node if needed, then reconnect it`;
        case "at-capacity":
            return `device worker is at capacity (all worker slots in use): ${deviceId}; stop an existing worker environment or retry when a slot is free`;
        default:
            return `device worker availability is unknown: ${deviceId}; verify the node host is paired and connected, then retry`;
    }
}
export function bindDeviceWorkerReconciliation(service, reconcile) {
    DEVICE_WORKER_RECONCILIATION.set(service, reconcile);
}
export async function reconcileDeviceWorker(service, deviceId) {
    const reconcile = service ? DEVICE_WORKER_RECONCILIATION.get(service) : undefined;
    return reconcile ? await reconcile(deviceId) : [];
}
function requireDeviceId(profile) {
    const deviceId = profile.device;
    if (typeof deviceId !== "string" || !deviceId.trim()) {
        throw new WorkerProviderError("device worker profile requires a device setting");
    }
    return deviceId.trim();
}
function hasPairedNodeRole(device) {
    return Boolean(device && hasEffectivePairedDeviceRole(device, "node"));
}
function isWithinDeviceDormancy(device, nowMs) {
    const disconnectedAtMs = device.nodeSurface?.lastDisconnectedAtMs;
    // Legacy or crash-interrupted records have no exact disconnect boundary. Keep
    // them fail-safe dormant until a later connection lifecycle records one.
    return disconnectedAtMs === undefined || nowMs - disconnectedAtMs < DEVICE_WORKER_DORMANCY_MS;
}
function deviceLeaseId(deviceId, operationId) {
    const deviceHash = createHash("sha256").update(deviceId).digest("hex");
    const operationHash = createHash("sha256").update(operationId).digest("hex");
    return `device:${deviceHash}:${operationHash.slice(0, 32)}`;
}
/** Core runtime for already-paired node hosts; pairing remains the durable trust owner. */
export function createDeviceWorkerRuntime(options) {
    const now = options.now ?? Date.now;
    let nodeTransport;
    const launchAdapter = createNodeWorkerLaunchAdapter({ getTransport: () => nodeTransport });
    const findConnectedNode = async (deviceId) => (await nodeTransport?.listCurrentNodes())?.find((node) => node.nodeId === deviceId);
    const resolveAvailability = async (deviceId) => {
        const [paired, connected] = await Promise.all([
            options.getPairedDevice(deviceId),
            findConnectedNode(deviceId),
        ]);
        const current = connected && nodeTransport?.isCurrent(connected) ? connected : undefined;
        // Transport availability is runtime-neutral; only worker-turn placement consumes a slot.
        const unavailableReason = !hasPairedNodeRole(paired)
            ? "unpaired"
            : !current
                ? nodeTransport?.isConnected?.(deviceId)
                    ? "hosting-unavailable"
                    : "disconnected"
                : undefined;
        const issue = nodeTransport?.getIssue?.(deviceId);
        return {
            available: unavailableReason === undefined,
            ...(unavailableReason === undefined && current ? { node: current } : {}),
            ...(issue ? { issue } : {}),
            ...(unavailableReason ? { unavailableReason } : {}),
        };
    };
    const provider = {
        id: DEVICE_WORKER_PROVIDER_ID,
        supportedExecutionModes: ["worker-turn", "remote-exec"],
        provisionBeforeInstallation: true,
        resolveAllocation: async (profile, operationId) => ({
            leaseId: deviceLeaseId(requireDeviceId(profile), operationId),
            sharedHost: true,
        }),
        provision: async (profile, operationId) => {
            const deviceId = requireDeviceId(profile);
            const availability = await resolveAvailability(deviceId);
            if (!availability.available) {
                throw new WorkerProviderError(deviceUnavailableText(deviceId, availability));
            }
            return {
                ...(await provider.resolveAllocation(profile, operationId)),
                node: { deviceId },
            };
        },
        inspect: async ({ profile }) => {
            const deviceId = requireDeviceId(profile);
            const paired = await options.getPairedDevice(deviceId);
            if (!hasPairedNodeRole(paired)) {
                return { status: "unknown" };
            }
            const connected = await findConnectedNode(deviceId);
            if (connected) {
                return { status: "active", sharedHost: true };
            }
            return isWithinDeviceDormancy(paired, now()) ? { status: "dormant" } : { status: "unknown" };
        },
        destroy: async () => { },
    };
    return {
        provider,
        resolveAvailability,
        launchNodeWorker: launchAdapter.launch,
        getNodeTransport: () => nodeTransport,
        bindNodeTransport: (transport) => {
            nodeTransport = transport;
        },
    };
}
