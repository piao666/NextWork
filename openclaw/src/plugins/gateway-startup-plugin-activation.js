import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { collectConfiguredAgentHarnessRuntimes } from "../agents/harness-runtimes.js";
import { hasExplicitChannelConfig } from "./channel-presence-policy.js";
import { resolveEffectivePluginActivationState } from "./config-state.js";
import { isPluginEnabledByDefaultForPlatform } from "./default-enablement.js";
import { blocksPluginStartup, hasConfiguredActivationPath, listManifestChannelIds, } from "./gateway-startup-plugin-config.js";
import { manifestOwnsConfiguredModelProvider, manifestOwnsConfiguredSpeechProvider, manifestOwnsConfiguredWebSearchProvider, } from "./gateway-startup-plugin-providers.js";
import { manifestOwnsWorkerProvider } from "./worker-provider-manifest.js";
export function addRequiredAgentHarnessPluginIds(target, params) {
    const requiredAgentHarnessRuntimes = new Set(collectConfiguredAgentHarnessRuntimes(params.activationSourceConfig, {
        includeImplicitRuntimePreferences: false,
    }));
    if (requiredAgentHarnessRuntimes.size === 0) {
        return;
    }
    for (const plugin of params.index.plugins) {
        if (plugin.startup.agentHarnesses.some((runtime) => requiredAgentHarnessRuntimes.has(runtime)) &&
            passesPluginStartupPolicy({ ...params, plugin }, "harness")) {
            target.add(plugin.pluginId);
        }
    }
}
function resolveStartupActivationState(params, autoEnabledReason) {
    return resolveEffectivePluginActivationState({
        id: params.plugin.pluginId,
        origin: params.plugin.origin,
        config: params.pluginsConfig,
        rootConfig: params.config,
        enabledByDefault: isPluginEnabledByDefaultForPlatform(params.plugin, params.platform),
        activationSource: params.activationSource,
        ...(autoEnabledReason ? { autoEnabledReason } : {}),
    });
}
function hasExplicitHookPolicyConfig(entry) {
    return (entry?.hooks?.allowConversationAccess === true ||
        entry?.hooks?.allowPromptInjection === true ||
        entry?.hooks?.timeoutMs !== undefined ||
        (entry?.hooks?.timeouts !== undefined && Object.keys(entry.hooks.timeouts).length > 0));
}
function passesPluginStartupPolicy(params, policy) {
    const { activationSource, plugin, pluginsConfig } = params;
    // Bundled speech contracts remain available even when global plugin activation is disabled.
    if ((policy !== "speech" && (!pluginsConfig.enabled || !activationSource.plugins.enabled)) ||
        blocksPluginStartup({
            pluginId: plugin.pluginId,
            pluginsConfig,
            activationSourcePlugins: activationSource.plugins,
        })) {
        return false;
    }
    if (policy === "harness" &&
        [pluginsConfig, activationSource.plugins].some((config) => config.allow.length > 0 && !config.allow.includes(plugin.pluginId))) {
        return false;
    }
    const bundled = plugin.origin === "bundled";
    // Authored harness/root intent and speech ownership activate bundled owners without defaults.
    if (bundled && (policy === "harness" || policy === "speech" || policy === "root")) {
        return true;
    }
    // External config-path owners require authored trust; ambient matching alone must not start them.
    if (policy === "root" &&
        activationSource.plugins.allow.length > 0 &&
        !activationSource.plugins.allow.includes(plugin.pluginId)) {
        return false;
    }
    const activationState = resolveStartupActivationState(params, policy === "worker" ? "cloud worker provider required" : undefined);
    if (!activationState.enabled) {
        return false;
    }
    if (policy === "harness" || policy === "implicit-external") {
        return true;
    }
    if (policy === "hook") {
        return (activationState.explicitlyEnabled ||
            hasExplicitHookPolicyConfig(activationSource.plugins.entries[plugin.pluginId]));
    }
    return bundled || activationState.explicitlyEnabled;
}
function manifestOwnsConfiguredContract(manifest, contractKey, configuredProviderIds) {
    return (configuredProviderIds.size > 0 &&
        (manifest?.contracts?.[contractKey] ?? []).some((providerId) => {
            const normalized = normalizeOptionalLowercaseString(providerId);
            return normalized ? configuredProviderIds.has(normalized) : false;
        }));
}
function manifestOwnsConfiguredContractGroup(manifest, configuredProviderIds) {
    return Object.entries(configuredProviderIds).some(([contractKey, providerIds]) => manifestOwnsConfiguredContract(manifest, contractKey, providerIds));
}
// Earlier ownership wins; evaluating descriptors lazily preserves startup precedence and imports.
const GATEWAY_STARTUP_ACTIVATION_POLICIES = [
    {
        policy: "harness",
        matches: ({ plugin, requiredAgentHarnessRuntimes }) => plugin.startup.agentHarnesses.some((runtime) => requiredAgentHarnessRuntimes.has(runtime)),
    },
    {
        policy: "root",
        matches: ({ manifest, activationSource, config }) => hasConfiguredActivationPath({ manifest, config: activationSource.rootConfig ?? config }),
    },
    {
        policy: "worker",
        matches: ({ manifest, configuredWorkerProviderIds }) => manifestOwnsWorkerProvider(manifest, configuredWorkerProviderIds),
    },
    {
        policy: "speech",
        matches: ({ manifest, configuredSpeechProviderIds }) => manifestOwnsConfiguredSpeechProvider({ manifest, configuredSpeechProviderIds }),
    },
    {
        policy: "implicit-external",
        matches: ({ manifest, configuredWebSearchProviderIds }) => manifestOwnsConfiguredWebSearchProvider({ manifest, configuredWebSearchProviderIds }),
    },
    {
        policy: "provider",
        matches: ({ manifest, configuredModelProviderIds }) => manifestOwnsConfiguredModelProvider({ manifest, configuredModelProviderIds }),
    },
    {
        policy: "provider",
        matches: ({ manifest, configuredGenerationProviderIds }) => manifestOwnsConfiguredContractGroup(manifest, configuredGenerationProviderIds),
    },
    {
        policy: "provider",
        matches: ({ manifest, configuredVoiceProviderIds }) => manifestOwnsConfiguredContractGroup(manifest, configuredVoiceProviderIds),
    },
    {
        policy: "implicit-external",
        matches: ({ manifest, configuredMemoryEmbeddingProviderIds }) => manifestOwnsConfiguredContract(manifest, "embeddingProviders", configuredMemoryEmbeddingProviderIds),
    },
    {
        policy: "hook",
        matches: ({ activationSource, manifest, plugin }) => manifest?.activation?.onCapabilities?.includes("hook") === true ||
            hasExplicitHookPolicyConfig(activationSource.plugins.entries[plugin.pluginId]),
    },
    {
        policy: "tool",
        // Tool factories execute synchronously while an agent surface is built. Load enabled owners
        // at the Gateway lifecycle boundary so a first concurrent turn cannot block control traffic.
        matches: ({ manifest }) => (manifest?.contracts?.tools?.length ?? 0) > 0,
    },
    {
        policy: "provider",
        matches: ({ manifest }) => (manifest?.contracts?.trustedToolPolicies?.length ?? 0) > 0,
    },
];
/** Evaluates manifest-owned startup surfaces in their original precedence order. */
export function canStartGatewayStartupPlugin(params) {
    return GATEWAY_STARTUP_ACTIVATION_POLICIES.some(({ matches, policy }) => matches(params) && passesPluginStartupPolicy(params, policy));
}
export function canStartConfiguredChannelPlugin(params) {
    const { activationSource, config, manifestLookup, plugin, pluginsConfig } = params;
    if (!pluginsConfig.enabled ||
        pluginsConfig.deny.includes(plugin.pluginId) ||
        pluginsConfig.entries[plugin.pluginId]?.enabled === false) {
        return false;
    }
    const explicitBundledChannelConfig = plugin.origin === "bundled" &&
        listManifestChannelIds(manifestLookup, plugin.pluginId).some((channelId) => hasExplicitChannelConfig({
            config: activationSource.rootConfig ?? config,
            channelId,
        }));
    if (pluginsConfig.allow.length > 0 &&
        !pluginsConfig.allow.includes(plugin.pluginId) &&
        !explicitBundledChannelConfig) {
        return false;
    }
    if (plugin.origin === "bundled") {
        return true;
    }
    const activationState = resolveStartupActivationState(params);
    return activationState.enabled && activationState.explicitlyEnabled;
}
