import { loadPairedDevicePairingStoreRecord } from "./device-pairing-store.js";
import { getPairedDevice, hasEffectivePairedDeviceRole, resolveNodePairingGeneration, resolveNodePairingState, } from "./device-pairing.js";
function toPairedDeviceNodeBinding(state) {
    return state
        ? {
            identity: state.identity.key,
            ...(state.generation ? { generation: state.generation.key } : {}),
        }
        : undefined;
}
/** Project only authenticated node-role bindings from the caller's loaded device snapshot. */
export function projectPairedDeviceNodeBindings(pairedDevices) {
    const bindings = new Map();
    for (const device of pairedDevices) {
        const binding = toPairedDeviceNodeBinding(resolveNodePairingState(device));
        if (binding) {
            bindings.set(device.deviceId, binding);
        }
    }
    return bindings;
}
export async function captureNodePairingState(nodeId, baseDir) {
    return resolveNodePairingState(await getPairedDevice(nodeId, baseDir));
}
export async function resolveCurrentPairedDeviceNodeBinding(nodeId) {
    return toPairedDeviceNodeBinding(await captureNodePairingState(nodeId));
}
export function isPairedDeviceNodeBindingCurrent(nodeId, expected) {
    const current = toPairedDeviceNodeBinding(resolveNodePairingState(loadPairedDevicePairingStoreRecord(nodeId)));
    return Boolean(current &&
        current.identity === expected.identity &&
        (!expected.generation || current.generation === expected.generation));
}
export async function captureNodePairingGeneration(nodeId) {
    return (await captureNodePairingState(nodeId))?.generation ?? null;
}
/** Binds a connected session to the exact device key and node token used for authentication. */
export async function captureAuthenticatedNodePairingState(params) {
    const device = await getPairedDevice(params.nodeId, params.baseDir);
    if (!device ||
        device.publicKey !== params.publicKey ||
        device.tokens?.node?.token !== params.token ||
        !hasEffectivePairedDeviceRole(device, "node")) {
        return null;
    }
    return resolveNodePairingState(device);
}
export async function isNodePairingGenerationCurrent(generation) {
    const current = resolveNodePairingGeneration(await getPairedDevice(generation.nodeId));
    return current?.key === generation.key;
}
