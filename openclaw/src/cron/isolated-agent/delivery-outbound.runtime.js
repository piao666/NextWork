import { createChannelReplyTransform } from "../../channels/message/reply-transform.js";
import { getLoadedChannelPluginForRead } from "../../channels/plugins/registry-loaded.js";
import { normalizeAnyChannelId } from "../../channels/registry-normalize.js";
export { createOutboundSendDeps } from "../../cli/outbound-send-deps.js";
export { durableMessageBatchMayHaveReachedRecipient, sendDurableMessageBatchCore, } from "../../channels/message/runtime.js";
export { resolveAgentOutboundIdentity } from "../../infra/outbound/identity.js";
export { buildOutboundSessionContext } from "../../infra/outbound/session-context.js";
export { enqueueSystemEvent } from "../../infra/system-events.js";
export function resolveCronChannelReplyTransform(params) {
    const channelId = normalizeAnyChannelId(params.channel) ?? params.channel;
    const messaging = getLoadedChannelPluginForRead(channelId)?.messaging;
    const transform = createChannelReplyTransform({ ...params, messaging });
    return transform ? { apply: transform } : undefined;
}
