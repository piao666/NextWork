import { resolveOutboundChannelPlugin } from "../../infra/outbound/channel-resolution.js";
import { resolveOutboundSessionRoute, } from "../../infra/outbound/outbound-session.js";
import { resolveChannelTarget, } from "../../infra/outbound/target-resolver.js";
export { getLoadedChannelPluginForRead } from "../../channels/plugins/registry-loaded.js";
export { mapAllowFromEntries } from "../../plugin-sdk/channel-config-helpers.js";
export { resolveFirstBoundAccountId } from "../../routing/bound-account-read.js";
/** Resolves a cron delivery target through channel plugins with bootstrap allowed. */
export async function resolveChannelTargetForDelivery(params) {
    // Delivery may be the first channel touch after startup; allow bootstrap so
    // plugin config and account metadata are available before target resolution.
    const plugin = resolveOutboundChannelPlugin({
        channel: params.channel,
        cfg: params.cfg,
        agentId: params.agentId,
        allowBootstrap: true,
    });
    try {
        return await resolveChannelTarget({
            cfg: params.cfg,
            channel: params.channel,
            input: params.input,
            accountId: params.accountId,
            unknownTargetMode: "normalized",
            plugin,
        });
    }
    catch (err) {
        return {
            ok: false,
            error: err instanceof Error ? err : new Error(String(err)),
        };
    }
}
/** Resolves the outbound session route used for cron delivery threading and mirrors. */
export async function resolveOutboundSessionRouteForDelivery(params) {
    // Route lookup also bootstraps the plugin so canonical thread/session mapping
    // matches the send-time channel runtime.
    const plugin = resolveOutboundChannelPlugin({
        channel: params.channel,
        cfg: params.cfg,
        agentId: params.agentId,
        allowBootstrap: true,
    });
    return await resolveOutboundSessionRoute({ ...params, plugin });
}
/** Returns whether a channel can canonicalize outbound cron delivery sessions. */
export function channelCanResolveOutboundSessionRoute(params) {
    return Boolean(resolveOutboundChannelPlugin({
        channel: params.channel,
        cfg: params.cfg,
        agentId: params.agentId,
        allowBootstrap: true,
    })?.messaging?.resolveOutboundSessionRoute);
}
