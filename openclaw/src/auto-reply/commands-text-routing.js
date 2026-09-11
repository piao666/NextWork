/** Text-command routing decisions for surfaces that may also support native commands. */
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { listChannelPlugins } from "../channels/plugins/index.js";
import { getActivePluginChannelRegistryVersion, requireActivePluginChannelRegistry, } from "../plugins/runtime.js";
/** Cached native-command surface lookup, invalidated by active plugin-registry version. */
let cachedNativeCommandSurfaces = null;
let cachedNativeCommandSurfacesVersion = -1;
let cachedNativeCommandSurfacesRegistry = null;
/** Returns whether a surface can receive provider-native slash commands. */
export function isNativeCommandSurface(surface) {
    const normalized = normalizeOptionalLowercaseString(surface);
    if (!normalized) {
        return false;
    }
    const activeRegistry = requireActivePluginChannelRegistry();
    const registryVersion = getActivePluginChannelRegistryVersion();
    if (!cachedNativeCommandSurfaces ||
        cachedNativeCommandSurfacesVersion !== registryVersion ||
        cachedNativeCommandSurfacesRegistry !== activeRegistry) {
        cachedNativeCommandSurfaces = new Set(listChannelPlugins()
            .filter((plugin) => plugin.capabilities?.nativeCommands === true)
            .map((plugin) => plugin.id));
        cachedNativeCommandSurfacesVersion = registryVersion;
        cachedNativeCommandSurfacesRegistry = activeRegistry;
    }
    return cachedNativeCommandSurfaces.has(normalized);
}
/** Decides whether text slash commands remain active for the current surface/config pair. */
export function shouldHandleTextCommands(params) {
    if (params.commandSource === "native") {
        return true;
    }
    if (params.cfg.commands?.text !== false) {
        return true;
    }
    return !isNativeCommandSurface(params.surface);
}
