import { resolveBundledChannelGatewayAuthBypassPaths } from "../channels/plugins/gateway-auth-bypass.js";
import { registerPluginMetadataProcessMemoLifecycleClear } from "../plugins/plugin-metadata-lifecycle.js";
import { isProtectedPluginRoutePathFromContext, } from "./server/plugins-http/path-context.js";
// Bypass paths come from plugin-declared artifacts, not config bytes alone. A
// metadata lifecycle reset can replace that contract while the config object
// identity stays stable, so the cache must roll to a fresh generation on reset
// or a replaced channel plugin keeps its predecessor's HTTP auth exceptions.
let pluginGatewayAuthBypassPathsCache = new WeakMap();
registerPluginMetadataProcessMemoLifecycleClear(() => {
    pluginGatewayAuthBypassPathsCache = new WeakMap();
});
async function resolvePluginGatewayAuthBypassPaths(configSnapshot) {
    const paths = new Set();
    const configuredChannels = configSnapshot.channels;
    if (!configuredChannels || Object.keys(configuredChannels).length === 0) {
        return paths;
    }
    for (const channelId of Object.keys(configuredChannels)) {
        for (const path of await resolveBundledChannelGatewayAuthBypassPaths({
            channelId,
            cfg: configSnapshot,
        })) {
            paths.add(path);
        }
    }
    return paths;
}
export function getCachedPluginGatewayAuthBypassPaths(configSnapshot) {
    const cache = pluginGatewayAuthBypassPathsCache;
    const cached = cache.get(configSnapshot);
    if (cached) {
        return cached;
    }
    const resolved = resolvePluginGatewayAuthBypassPaths(configSnapshot).catch((error) => {
        // Evict from the owning generation only; a stale failure settling after a
        // lifecycle reset must not drop a freshly cached entry.
        cache.delete(configSnapshot);
        throw error;
    });
    cache.set(configSnapshot, resolved);
    return resolved;
}
export function shouldEnforceDefaultPluginGatewayAuth(pathContext) {
    return (pathContext.malformedEncoding ||
        pathContext.decodePassLimitReached ||
        isProtectedPluginRoutePathFromContext(pathContext));
}
