import { shouldLoadChannelPluginInSetupRuntime } from "./loader-channel-setup.js";
/** Converts loader intent into explicit entrypoint and activation behavior. */
export function resolvePluginRegistrationPlan(params) {
    if (params.canLoadScopedSetupOnlyChannelPlugin) {
        return {
            mode: "setup-only",
            loadSetupEntry: true,
            loadSetupRuntimeEntry: false,
            runRuntimeCapabilityPolicy: false,
            runFullActivationOnlyRegistrations: false,
        };
    }
    if (params.scopedSetupOnlyChannelPluginRequested &&
        params.requireSetupEntryForSetupOnlyChannelPlugins) {
        return null;
    }
    if (!params.enableStateEnabled) {
        return null;
    }
    if (params.toolDiscovery) {
        return {
            mode: "tool-discovery",
            loadSetupEntry: false,
            loadSetupRuntimeEntry: false,
            runRuntimeCapabilityPolicy: true,
            runFullActivationOnlyRegistrations: false,
        };
    }
    const loadSetupRuntimeEntry = params.shouldLoadModules &&
        !params.validateOnly &&
        shouldLoadChannelPluginInSetupRuntime({
            manifestChannels: params.manifestRecord.channels,
            setupSource: params.manifestRecord.setupSource,
            cfg: params.cfg,
            env: params.env,
            channelPluginLoadIntent: params.channelPluginLoadIntent,
        });
    if (loadSetupRuntimeEntry) {
        return {
            mode: "setup-runtime",
            loadSetupEntry: true,
            loadSetupRuntimeEntry: true,
            runRuntimeCapabilityPolicy: false,
            runFullActivationOnlyRegistrations: false,
        };
    }
    const mode = params.shouldActivate ? "full" : "discovery";
    return {
        mode,
        loadSetupEntry: false,
        loadSetupRuntimeEntry: false,
        runRuntimeCapabilityPolicy: true,
        runFullActivationOnlyRegistrations: mode === "full",
    };
}
