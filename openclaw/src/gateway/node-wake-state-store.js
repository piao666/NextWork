export const nodeWakeStateByOwner = new Map();
export const nodeWakeOwnerBySignal = new WeakMap();
export function nodeWakeStateKey(nodeId, pairingGeneration) {
    return JSON.stringify([nodeId.trim(), pairingGeneration?.trim() || null]);
}
