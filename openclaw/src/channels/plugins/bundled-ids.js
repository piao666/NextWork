/**
 * Bundled channel id listing helpers.
 *
 * Reads generated channel catalog entries for current package/cache scope.
 */
import { listChannelCatalogEntries } from "../../plugins/channel-catalog-registry.js";
import { resolveBundledChannelRootScope } from "./bundled-root.js";
/**
 * Lists bundled channel ids for a package root/cache scope.
 */
function listBundledChannelIdsForRoot(_packageRoot, env = process.env, discovery) {
    return listChannelCatalogEntries({
        origin: "bundled",
        env,
        discovery,
    })
        .map((entry) => entry.channel.id)
        .filter((channelId) => Boolean(channelId))
        .toSorted((left, right) => left.localeCompare(right));
}
/**
 * Lists bundled channel ids for the current runtime root scope.
 */
export function listBundledChannelIds(env = process.env, discovery) {
    return listBundledChannelIdsForRoot(resolveBundledChannelRootScope(env).cacheKey, env, discovery);
}
