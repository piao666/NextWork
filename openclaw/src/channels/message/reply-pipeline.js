import { resolveResponsePrefixTemplate } from "../../auto-reply/reply/response-prefix-template.js";
import { resolveSourceReplyDeliveryMode, } from "../../auto-reply/reply/source-reply-delivery-mode.js";
import { getLoadedChannelPluginForRead } from "../plugins/registry-loaded.js";
import { normalizeAnyChannelId } from "../registry-normalize.js";
import { createReplyPrefixContext, createReplyPrefixOptions, } from "../reply-prefix.js";
import { createTypingCallbacks, } from "../typing.js";
import { applyChannelReplyTransform, bindChannelReplyTransformOwner } from "./reply-transform.js";
export { createReplyPrefixContext, createReplyPrefixOptions, createTypingCallbacks };
/** Resolves whether a channel reply should use source delivery, message tools, or direct sending. */
export function resolveChannelSourceReplyDeliveryMode(params) {
    return resolveSourceReplyDeliveryMode(params);
}
/** Builds the reply pipeline used by channel turns and plugin SDK reply helpers. */
export function createChannelReplyPipeline(params) {
    const channelId = params.channel
        ? (normalizeAnyChannelId(params.channel) ?? params.channel)
        : undefined;
    let plugin;
    let pluginMessagingResolved = false;
    const resolvePluginMessaging = () => {
        // Load the channel plugin lazily so reply-pipeline construction stays cheap for hot turn paths.
        // The resolved transform is process-stable for this pipeline; plugin registry
        // changes require a new pipeline rather than repeated hot-path lookups.
        if (pluginMessagingResolved) {
            return plugin?.messaging;
        }
        pluginMessagingResolved = true;
        plugin = channelId ? getLoadedChannelPluginForRead(channelId) : undefined;
        return plugin?.messaging;
    };
    const transformPluginReply = (payload) => {
        const messaging = resolvePluginMessaging();
        if (messaging?.transformReplyPayload) {
            bindChannelReplyTransformOwner(transformPluginReply, messaging, params.accountId);
        }
        return applyChannelReplyTransform({
            messaging,
            payload,
            cfg: params.cfg,
            accountId: params.accountId,
        });
    };
    const transformReplyPayload = params.transformReplyPayload
        ? params.transformReplyPayload
        : channelId
            ? transformPluginReply
            : undefined;
    const prefixOptions = createReplyPrefixOptions({
        cfg: params.cfg,
        agentId: params.agentId,
        channel: params.channel,
        accountId: params.accountId,
    });
    return {
        ...prefixOptions,
        resolveResponsePrefix: () => resolveResponsePrefixTemplate(prefixOptions.responsePrefix, prefixOptions.responsePrefixContextProvider()),
        ...(transformReplyPayload ? { transformReplyPayload } : {}),
        ...(params.typingCallbacks
            ? { typingCallbacks: params.typingCallbacks }
            : params.typing
                ? { typingCallbacks: createTypingCallbacks(params.typing) }
                : {}),
    };
}
