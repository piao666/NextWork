import { maybeResolvePluginMessagingTarget } from "./target-normalization.js";
/** Resolves an id-like outbound target through the channel plugin directory. */
export async function maybeResolveIdLikeTarget(params) {
    const target = await maybeResolvePluginMessagingTarget({
        ...params,
        requireIdLike: true,
    });
    if (!target) {
        return undefined;
    }
    return target;
}
