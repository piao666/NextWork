// Resolves runtime queue settings after considering provider fallback health.
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { getLoadedChannelPlugin } from "../../../channels/plugins/index.js";
import { resolveQueueSettingsCore } from "./settings.js";
/** Resolves plugin-provided debounce defaults for a channel queue. */
function resolvePluginDebounce(channelKey) {
    if (!channelKey) {
        return undefined;
    }
    const plugin = getLoadedChannelPlugin(channelKey);
    const value = plugin?.defaults?.queue?.debounceMs;
    return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : undefined;
}
/** Resolves queue settings with channel plugin defaults layered into core config. */
export function resolveQueueSettings(params) {
    const channelKey = normalizeOptionalLowercaseString(params.channel);
    return resolveQueueSettingsCore({
        ...params,
        pluginDebounceMs: params.pluginDebounceMs ?? resolvePluginDebounce(channelKey),
    });
}
