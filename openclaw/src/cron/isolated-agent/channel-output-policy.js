/** Reads channel plugin output/threading policy for isolated cron delivery. */
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { createLazyImportLoader } from "../../shared/lazy-promise.js";
const channelPluginRuntimeLoader = createLazyImportLoader(() => import("../../channels/plugins/index.js"));
/** Resolves channel-specific cron output preferences from loaded channel plugins. */
export async function resolveCronChannelOutputPolicy(channel, opts) {
    const channelId = normalizeOptionalLowercaseString(channel);
    if (!channelId) {
        return { preferFinalAssistantVisibleText: opts?.deliveryRequested !== true };
    }
    const { getChannelPlugin } = await channelPluginRuntimeLoader.load();
    return {
        preferFinalAssistantVisibleText: getChannelPlugin(channelId)?.outbound?.preferFinalAssistantVisibleText === true,
    };
}
/** Resolves the provider-specific current-thread target for a delivery address. */
export async function resolveCurrentChannelTarget(params) {
    if (!params.to) {
        return undefined;
    }
    const channelId = normalizeOptionalLowercaseString(params.channel);
    if (!channelId) {
        return params.to;
    }
    const { getChannelPlugin } = await channelPluginRuntimeLoader.load();
    return (getChannelPlugin(channelId)?.threading?.resolveCurrentChannelId?.({
        to: params.to,
        threadId: params.threadId,
    }) ?? params.to);
}
