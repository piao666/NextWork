const INTERNAL_REALTIME_VOICE_PROVIDER = Symbol.for("openclaw.internal.realtime-voice-provider.v1");
function readInternalRealtimeVoiceProviderApi(provider) {
    const value = Reflect.get(provider, INTERNAL_REALTIME_VOICE_PROVIDER);
    if (!value || typeof value !== "object") {
        return undefined;
    }
    const api = value;
    return typeof api.isBrowserSessionConfigured === "function"
        ? api
        : undefined;
}
export function isInternalRealtimeVoiceBrowserSessionConfigured(params) {
    return readInternalRealtimeVoiceProviderApi(params.provider)?.isBrowserSessionConfigured({
        cfg: params.cfg,
        providerConfig: params.providerConfig,
        agentId: params.agentId,
    });
}
export function resolveInternalRealtimeVoiceBrowserSessionCapabilities(params) {
    return readInternalRealtimeVoiceProviderApi(params.provider)?.resolveBrowserSessionCapabilities?.({
        cfg: params.cfg,
        providerConfig: params.providerConfig,
        agentId: params.agentId,
        model: params.model,
    });
}
export function isInternalRealtimeVoiceGatewayRelayConfigured(params) {
    return readInternalRealtimeVoiceProviderApi(params.provider)?.isGatewayRelayConfigured?.({
        cfg: params.cfg,
        providerConfig: params.providerConfig,
        agentId: params.agentId,
    });
}
export function resolveInternalRealtimeVoiceGatewayRelayCapabilities(params) {
    return readInternalRealtimeVoiceProviderApi(params.provider)?.resolveGatewayRelayCapabilities?.({
        cfg: params.cfg,
        providerConfig: params.providerConfig,
        model: params.model,
    });
}
export function resolveInternalRealtimeVoiceGatewayRelayLaunchError(params) {
    return readInternalRealtimeVoiceProviderApi(params.provider)?.validateGatewayRelayLaunch?.({
        cfg: params.cfg,
        providerConfig: params.providerConfig,
        model: params.model,
        autoRespondToAudio: params.autoRespondToAudio,
    });
}
export async function cancelInternalRealtimeVoiceBrowserSession(params) {
    await readInternalRealtimeVoiceProviderApi(params.provider)?.cancelBrowserSession?.(params.request, params.session);
}
