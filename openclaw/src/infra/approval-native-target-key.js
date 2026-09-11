import { channelRouteDedupeKey } from "../plugin-sdk/channel-route.js";
/** Builds the stable dedupe key used to compare channel-native approval targets. */
export function buildChannelApprovalNativeTargetKey(target) {
    return channelRouteDedupeKey({
        to: target.to,
        threadId: target.threadId,
    });
}
