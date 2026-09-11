import { updatePairedDeviceNodeSurfaceInTransaction } from "./device-pairing-store.js";
import { resolveNodePairingGeneration, withPairedDeviceRecords, } from "./device-pairing.js";
async function updatePairedNodeGenerationSurface(params) {
    return await withPairedDeviceRecords(params.baseDir, () => {
        const value = updatePairedDeviceNodeSurfaceInTransaction(params.nodeId, params.baseDir, (device) => {
            const generation = resolveNodePairingGeneration(device);
            if (!device?.nodeSurface ||
                params.isCurrent?.() === false ||
                params.expectedPairingGeneration.nodeId !== device.deviceId ||
                generation?.key !== params.expectedPairingGeneration.key) {
                return { value: false, persist: false };
            }
            return {
                value: true,
                persist: true,
                nodeSurface: params.update(device.nodeSurface),
            };
        });
        // The row transaction validates durable generation ownership; the shared
        // lock also prevents a local full-snapshot writer from replaying old facts.
        return { value, persist: false };
    });
}
/** Update the remote skill bins advertised by a paired node. */
export async function updatePairedNodeBins(nodeId, bins, expectedPairingGeneration, baseDir) {
    return await updatePairedNodeGenerationSurface({
        nodeId,
        expectedPairingGeneration,
        update: (surface) => ({ ...surface, bins }),
        baseDir,
    });
}
/** Persist current runner-host consent for one exact node connection generation. */
export async function updatePairedNodeSessionHost(params) {
    return await updatePairedNodeGenerationSurface({
        ...params,
        isCurrent: params.isConnectionCurrent,
        update: (surface) => ({ ...surface, sessionHost: params.sessionHost }),
    });
}
