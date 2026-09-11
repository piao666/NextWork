export class IngressAdoptionLostError extends Error {
    code;
    constructor(code) {
        super(`ingress adoption lost: ${code}`);
        this.name = "IngressAdoptionLostError";
        this.code = code;
    }
}
export function isIngressAdoptionLostError(error) {
    return error instanceof IngressAdoptionLostError;
}
export function createIngressSettleOwner(state, removeActive) {
    let settlePromise;
    let settled = false;
    return async (fn) => {
        if (settled) {
            return;
        }
        if (settlePromise) {
            await settlePromise;
            return;
        }
        settlePromise = (async () => {
            // Only mark settled after the tombstone/fail/release write commits.
            // Write failure must keep heartbeat + in-memory ownership (wedged > duplicated).
            await fn();
            settled = true;
            state.phase = "settled";
            removeActive(state);
        })();
        try {
            await settlePromise;
        }
        catch (err) {
            settlePromise = undefined;
            throw err;
        }
    };
}
export function activeClaimKey(claim) {
    return `${claim.id}\0${claim.claim.token}`;
}
export function resolveLaneKey(record, deriveLaneKey, reconcileStoredLaneKey) {
    const derivedLaneKey = deriveLaneKey?.(record);
    const storedLaneKey = record.laneKey;
    if (!reconcileStoredLaneKey ||
        storedLaneKey === undefined ||
        derivedLaneKey === undefined ||
        storedLaneKey === derivedLaneKey) {
        return derivedLaneKey ?? storedLaneKey ?? record.id;
    }
    return reconcileStoredLaneKey(record, storedLaneKey, derivedLaneKey)
        ? derivedLaneKey
        : storedLaneKey;
}
export function sortedKeys(keys) {
    return [...keys].toSorted((a, b) => a.localeCompare(b));
}
