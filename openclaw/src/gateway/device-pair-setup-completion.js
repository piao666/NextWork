import { confirmDevicePairSetupCompletionDelivery, consumeDeviceBootstrapTokenWithSetupCompletion, } from "../infra/device-bootstrap.js";
// Consumption retires the bearer and records an uncertain handoff before the
// response. A separate confirmation makes operator-visible success truthful.
export async function consumeSetupHandoff(params) {
    const completedAtMs = params.ts ?? Date.now();
    const consumed = await consumeDeviceBootstrapTokenWithSetupCompletion({
        token: params.token,
        deviceId: params.deviceId,
        completedAtMs,
        ...(params.pairedDeviceMatches ? { pairedDeviceMatches: params.pairedDeviceMatches } : {}),
        ...(params.baseDir ? { baseDir: params.baseDir } : {}),
    });
    return consumed;
}
/** Confirm the response completed before the operator can observe success. */
export async function confirmSetupHandoffDelivery(params) {
    const completion = params.handoff.completion;
    if (!completion) {
        return params.handoff;
    }
    const confirmed = await confirmDevicePairSetupCompletionDelivery({
        setupId: completion.setupId,
        deviceId: completion.deviceId,
        ...(params.baseDir ? { baseDir: params.baseDir } : {}),
    });
    return confirmed ? { record: params.handoff.record, completion: confirmed } : null;
}
/** Broadcast the already-committed completion; status reconciliation owns delivery loss. */
export function broadcastSetupHandoffCompletion(params) {
    const completion = params.handoff.completion;
    if (!completion || completion.deliveryState !== "confirmed") {
        return;
    }
    const payload = {
        setupId: completion.setupId,
        deviceId: completion.deviceId,
        ...(completion.deviceName ? { deviceName: completion.deviceName } : {}),
        access: completion.access,
        ts: completion.completedAtMs,
    };
    // Slow operator sockets drop this frame rather than being closed; the
    // recorded completion above is the recovery path, so the drop is bounded.
    params.broadcast("device.pair.setup.completed", payload, { dropIfSlow: true });
}
/** Tell the operator that replay is blocked but credential delivery is unknown. */
export function broadcastSetupHandoffDeliveryUncertain(params) {
    const completion = params.handoff.completion;
    if (!completion || completion.deliveryState !== "uncertain") {
        return;
    }
    const payload = {
        setupId: completion.setupId,
        deviceId: completion.deviceId,
        ...(completion.deviceName ? { deviceName: completion.deviceName } : {}),
        access: completion.access,
        ts: completion.completedAtMs,
    };
    params.broadcast("device.pair.setup.deliveryUncertain", payload, { dropIfSlow: true });
}
