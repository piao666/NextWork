/** Resolves channel and account context for command handlers. */
import { normalizeOptionalLowercaseString, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { getActivePluginChannelRegistry } from "../../plugins/runtime.js";
/** Resolves the command surface channel from inbound context and command state. */
export function resolveCommandSurfaceChannel(params) {
    const channel = params.ctx.OriginatingChannel ??
        params.command.channel ??
        params.ctx.Surface ??
        params.ctx.Provider;
    return normalizeOptionalLowercaseString(channel) ?? "";
}
/** Resolves command account id, falling back to plugin default account config. */
export function resolveChannelAccountId(params) {
    const accountId = normalizeOptionalString(params.ctx.AccountId) ?? "";
    if (accountId) {
        return accountId;
    }
    const channel = resolveCommandSurfaceChannel(params);
    const plugin = getActivePluginChannelRegistry()?.channels.find((entry) => entry.plugin.id === channel)?.plugin;
    const configuredDefault = normalizeOptionalString(plugin?.config.defaultAccountId?.(params.cfg));
    return configuredDefault || "default";
}
