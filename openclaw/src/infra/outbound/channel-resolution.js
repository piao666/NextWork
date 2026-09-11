import { getChannelPlugin, getLoadedChannelPlugin } from "../../channels/plugins/index.js";
import { getActivePluginRegistry } from "../../plugins/runtime.js";
import { getPluginRuntimeGatewayRequestScope } from "../../plugins/runtime/gateway-request-scope.js";
import { INTERNAL_MESSAGE_CHANNEL, isDeliverableMessageChannel, normalizeMessageChannel, } from "../../utils/message-channel.js";
import { bootstrapOutboundChannelPlugin } from "./channel-bootstrap.runtime.js";
import { findChannelPluginInRegistry } from "./runtime-visible-channels.js";
/** Normalizes a raw channel id and rejects non-deliverable/internal channels. */
export function normalizeDeliverableOutboundChannel(raw) {
    const normalized = normalizeMessageChannel(raw);
    if (!normalized || !isDeliverableMessageChannel(normalized)) {
        return undefined;
    }
    return normalized;
}
function getOutboundRuntimeRegistry() {
    return getPluginRuntimeGatewayRequestScope()?.pluginRegistry ?? getActivePluginRegistry();
}
function normalizeOutboundChannelForResolution(params) {
    const normalized = normalizeMessageChannel(params.channel);
    const deliverable = normalized && isDeliverableMessageChannel(normalized) ? normalized : undefined;
    if (deliverable || !normalized || normalized === INTERNAL_MESSAGE_CHANNEL) {
        return { channel: deliverable, didBootstrap: false };
    }
    const activeRuntimePlugin = resolveActivatedOutboundPluginFromRuntimeRegistry(normalized, getOutboundRuntimeRegistry() ?? undefined);
    if (activeRuntimePlugin) {
        return {
            channel: activeRuntimePlugin.id,
            didBootstrap: false,
        };
    }
    if (params.allowBootstrap !== true) {
        return { channel: undefined, didBootstrap: false };
    }
    // External channel ids remain normalized before their runtime is registered.
    // Bootstrap first, then let the runtime candidate lookup confirm sendability.
    const bootstrapRegistry = bootstrapOutboundChannelPlugin({
        channel: normalized,
        cfg: params.cfg,
        agentId: params.agentId,
    });
    const bootstrappedRuntimePlugin = resolveActivatedOutboundPluginFromRuntimeRegistry(normalized, bootstrapRegistry);
    return {
        channel: bootstrappedRuntimePlugin?.id ?? normalized,
        didBootstrap: true,
        ...(bootstrapRegistry ? { bootstrapRegistry } : {}),
    };
}
function resolveDirectFromRegistry(registry, channel) {
    return findChannelPluginInRegistry(registry, channel);
}
function messageAdapterCanSendText(message) {
    return typeof message?.send?.text === "function";
}
function resolveSendCapableMessageAdapter(plugin) {
    const message = plugin?.message;
    return messageAdapterCanSendText(message) ? message : undefined;
}
function channelPluginHasRuntimeOutboundSurface(plugin) {
    return Boolean(plugin?.outbound ?? resolveSendCapableMessageAdapter(plugin));
}
function channelPluginHasActivatedOutboundSurface(plugin) {
    return Boolean(plugin?.outbound?.sendText ||
        plugin?.outbound?.deliveryMode === "gateway" ||
        resolveSendCapableMessageAdapter(plugin));
}
function resolveRuntimeOutboundPlugin(plugin) {
    return channelPluginHasRuntimeOutboundSurface(plugin) ? plugin : undefined;
}
function resolveActivatedOutboundPlugin(plugin) {
    return channelPluginHasActivatedOutboundSurface(plugin) ? plugin : undefined;
}
function resolveRuntimeOutboundPluginCandidate(params) {
    const hasRuntimeSurface = params.requireActivatedRuntime
        ? channelPluginHasActivatedOutboundSurface
        : channelPluginHasRuntimeOutboundSurface;
    if (hasRuntimeSurface(params.loaded)) {
        return params.loaded;
    }
    if (hasRuntimeSurface(params.runtime)) {
        return params.runtime;
    }
    if (hasRuntimeSurface(params.bundled)) {
        return params.bundled;
    }
    if (params.allowSetupShell) {
        return params.loaded ?? params.setupFallback ?? params.bundled;
    }
    return undefined;
}
function resolveValueFromRuntimeRegistry(channel, resolveValue, registry = getOutboundRuntimeRegistry()) {
    const plugin = resolveDirectFromRegistry(registry ?? null, channel);
    return plugin ? resolveValue(plugin) : undefined;
}
function resolveDirectFromRuntimeRegistry(channel, registry) {
    return resolveValueFromRuntimeRegistry(channel, (plugin) => plugin, registry);
}
function resolveRuntimeOutboundPluginFromRuntimeRegistry(channel, registry) {
    return resolveValueFromRuntimeRegistry(channel, resolveRuntimeOutboundPlugin, registry);
}
function resolveActivatedOutboundPluginFromRuntimeRegistry(channel, registry) {
    return resolveValueFromRuntimeRegistry(channel, resolveActivatedOutboundPlugin, registry);
}
/** Resolves a deliverable outbound channel plugin, optionally bootstrapping it. */
export function resolveOutboundChannelPlugin(params) {
    const { channel: normalized, didBootstrap, bootstrapRegistry, } = normalizeOutboundChannelForResolution(params);
    if (!normalized) {
        return undefined;
    }
    const resolveLoaded = () => getLoadedChannelPlugin(normalized);
    const resolve = () => getChannelPlugin(normalized);
    const current = resolveLoaded();
    const requireActivatedRuntime = params.allowBootstrap === true;
    const runtimeCurrent = requireActivatedRuntime
        ? resolveActivatedOutboundPluginFromRuntimeRegistry(normalized, bootstrapRegistry)
        : resolveRuntimeOutboundPluginFromRuntimeRegistry(normalized, bootstrapRegistry);
    const setupFallback = resolveDirectFromRuntimeRegistry(normalized, bootstrapRegistry);
    const bundledCurrent = resolve();
    const candidate = resolveRuntimeOutboundPluginCandidate({
        loaded: current,
        runtime: runtimeCurrent,
        setupFallback,
        bundled: bundledCurrent,
        allowSetupShell: params.allowBootstrap !== true,
        requireActivatedRuntime,
    });
    if (candidate) {
        return candidate;
    }
    if (params.allowBootstrap !== true || didBootstrap) {
        return undefined;
    }
    const registry = bootstrapOutboundChannelPlugin({
        channel: normalized,
        cfg: params.cfg,
        agentId: params.agentId,
    });
    return resolveRuntimeOutboundPluginCandidate({
        loaded: resolveLoaded(),
        runtime: resolveActivatedOutboundPluginFromRuntimeRegistry(normalized, registry),
        setupFallback: resolveDirectFromRuntimeRegistry(normalized, registry),
        bundled: resolve(),
        requireActivatedRuntime: true,
    });
}
/** Resolves the message adapter for a deliverable outbound channel. */
export function resolveOutboundChannelMessageAdapter(params) {
    const { channel: normalized, didBootstrap, bootstrapRegistry, } = normalizeOutboundChannelForResolution(params);
    if (!normalized) {
        return undefined;
    }
    const current = resolveSendCapableMessageAdapter(getLoadedChannelPlugin(normalized)) ??
        resolveValueFromRuntimeRegistry(normalized, resolveSendCapableMessageAdapter, bootstrapRegistry) ??
        resolveSendCapableMessageAdapter(getChannelPlugin(normalized));
    if (current || params.allowBootstrap !== true || didBootstrap) {
        return current;
    }
    const registry = bootstrapOutboundChannelPlugin({
        channel: normalized,
        cfg: params.cfg,
        agentId: params.agentId,
    });
    return (resolveSendCapableMessageAdapter(getLoadedChannelPlugin(normalized)) ??
        resolveValueFromRuntimeRegistry(normalized, resolveSendCapableMessageAdapter, registry) ??
        resolveSendCapableMessageAdapter(getChannelPlugin(normalized)));
}
