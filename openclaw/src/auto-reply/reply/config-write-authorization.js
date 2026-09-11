/** Authorization helper for channel-originated config writes. */
import { authorizeConfigWrite, canBypassConfigWritePolicy, formatConfigWriteDeniedMessage, } from "../../channels/plugins/config-writes.js";
/** Resolves the denial message for config writes attempted from a channel. */
export function resolveConfigWriteDeniedText(params) {
    const writeAuth = authorizeConfigWrite({
        cfg: params.cfg,
        origin: { channelId: params.originChannelId, accountId: params.originAccountId },
        target: params.target,
        allowBypass: canBypassConfigWritePolicy({
            channel: params.channel ?? "",
            gatewayClientScopes: params.gatewayClientScopes,
        }),
    });
    if (writeAuth.allowed) {
        return null;
    }
    return formatConfigWriteDeniedMessage({
        result: writeAuth,
        fallbackChannelId: params.fallbackChannelId ?? params.originChannelId,
    });
}
