import { resolveOutboundChannelMessageAdapter } from "./channel-resolution.js";
export function resolveDeferredDeliveryAdmission(params, owner) {
    const adapter = resolveOutboundChannelMessageAdapter({
        channel: params.channel,
        cfg: params.cfg,
        agentId: owner?.agentId,
        allowBootstrap: true,
    });
    return adapter?.durableFinal?.admitDeferredDelivery?.(params) ?? { status: "allowed" };
}
