import { getChannelPlugin, listChannelPlugins } from "./registry.js";
export function listPairingChannels() {
    // Channel docking: pairing support is declared via plugin.pairing.
    return listChannelPlugins()
        .filter((plugin) => plugin.pairing)
        .map((plugin) => plugin.id);
}
export function getPairingAdapter(channelId) {
    const plugin = getChannelPlugin(channelId);
    return plugin?.pairing ?? null;
}
function requirePairingAdapter(channelId) {
    const adapter = getPairingAdapter(channelId);
    if (!adapter) {
        throw new Error(`Channel ${channelId} does not support pairing`);
    }
    return adapter;
}
export async function notifyPairingApproved(params) {
    // Extensions may provide adapter directly to bypass ESM module isolation
    const adapter = params.pairingAdapter ?? requirePairingAdapter(params.channelId);
    if (!adapter.notifyApproval) {
        return;
    }
    await adapter.notifyApproval({
        cfg: params.cfg,
        id: params.id,
        ...(params.accountId ? { accountId: params.accountId } : {}),
        ...(params.meta ? { meta: params.meta } : {}),
        runtime: params.runtime,
    });
}
