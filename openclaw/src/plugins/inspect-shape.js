import { hasKind } from "./slots.js";
function buildPluginCapabilityEntries(plugin, report) {
    return [
        { kind: "cli-backend", ids: plugin.cliBackendIds ?? [] },
        { kind: "text-inference", ids: plugin.providerIds },
        { kind: "embedding", ids: plugin.embeddingProviderIds },
        { kind: "speech", ids: plugin.speechProviderIds },
        { kind: "realtime-transcription", ids: plugin.realtimeTranscriptionProviderIds },
        { kind: "realtime-voice", ids: plugin.realtimeVoiceProviderIds },
        { kind: "media-understanding", ids: plugin.mediaUnderstandingProviderIds },
        { kind: "transcript-source", ids: plugin.transcriptSourceProviderIds },
        { kind: "document-extractors", ids: plugin.contracts?.documentExtractors ?? [] },
        { kind: "image-generation", ids: plugin.imageGenerationProviderIds },
        { kind: "video-generation", ids: plugin.videoGenerationProviderIds },
        { kind: "music-generation", ids: plugin.musicGenerationProviderIds },
        { kind: "web-content-extractors", ids: plugin.contracts?.webContentExtractors ?? [] },
        { kind: "web-fetch", ids: plugin.webFetchProviderIds },
        { kind: "web-search", ids: plugin.webSearchProviderIds },
        { kind: "migration-provider", ids: plugin.migrationProviderIds },
        { kind: "worker-provider", ids: plugin.contracts?.workerProviders ?? [] },
        {
            kind: "session-catalog",
            ids: report.sessionCatalogs
                .filter((entry) => entry.pluginId === plugin.id)
                .map((entry) => entry.provider.id),
        },
        { kind: "agent-harness", ids: plugin.agentHarnessIds },
        {
            kind: "context-engine",
            ids: plugin.status === "loaded" && hasKind(plugin.kind, "context-engine")
                ? (plugin.contextEngineIds ?? [])
                : [],
        },
        { kind: "channel", ids: plugin.channelIds },
        { kind: "gateway-discovery", ids: plugin.gatewayDiscoveryServiceIds },
    ].filter((entry) => entry.ids.length > 0);
}
function derivePluginInspectShape(params) {
    if (params.capabilityCount > 1) {
        return "hybrid-capability";
    }
    if (params.capabilityCount === 1) {
        return "plain-capability";
    }
    const hasOnlyHooks = params.typedHookCount + params.customHookCount > 0 &&
        params.toolCount === 0 &&
        params.commandCount === 0 &&
        params.cliCount === 0 &&
        params.serviceCount === 0 &&
        params.gatewayMethodCount === 0 &&
        params.httpRouteCount === 0;
    if (hasOnlyHooks) {
        return "hook-only";
    }
    return "non-capability";
}
export function buildPluginShapeSummary(params) {
    const capabilities = buildPluginCapabilityEntries(params.plugin, params.report);
    const typedHookCount = params.report.typedHooks.filter((entry) => entry.pluginId === params.plugin.id).length;
    const customHookCount = params.report.hooks.filter((entry) => entry.pluginId === params.plugin.id).length;
    const toolCount = params.report.tools.filter((entry) => entry.pluginId === params.plugin.id).length;
    const gatewayMethodCount = (params.report.gatewayMethodDescriptors ?? []).filter((descriptor) => descriptor.owner.kind === "plugin" && descriptor.owner.pluginId === params.plugin.id).length;
    const capabilityCount = capabilities.length;
    const shape = derivePluginInspectShape({
        capabilityCount,
        typedHookCount,
        customHookCount,
        toolCount,
        commandCount: params.plugin.commands.length,
        cliCount: params.plugin.cliCommands.length,
        serviceCount: params.plugin.services.length,
        gatewayMethodCount,
        httpRouteCount: params.plugin.httpRoutes,
    });
    return {
        shape,
        capabilityMode: capabilityCount === 0 ? "none" : capabilityCount === 1 ? "plain" : "hybrid",
        capabilityCount,
        capabilities,
    };
}
