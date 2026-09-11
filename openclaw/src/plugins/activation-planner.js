/** Computes which manifest-owned plugins need activation for commands, routes, providers, or capabilities. */
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { normalizePluginsConfig } from "./config-state.js";
import { hasExplicitManifestOwnerTrust, isBundledManifestOwner, passesManifestOwnerBasePolicy, } from "./manifest-owner-policy.js";
import { loadPluginManifestRegistryForPluginRegistry } from "./plugin-registry-contributions.js";
import { createPluginIdScopeSet, normalizePluginIdScope } from "./plugin-scope.js";
/** Returns a deterministic activation plan without importing plugin runtime modules. */
export function resolveManifestActivationPlan(params) {
    const onlyPluginIdSet = createPluginIdScopeSet(normalizePluginIdScope(params.onlyPluginIds));
    const registry = params.manifestRecords
        ? { plugins: params.manifestRecords, diagnostics: [] }
        : loadPluginManifestRegistryForPluginRegistry({
            config: params.config,
            workspaceDir: params.workspaceDir,
            env: params.env,
            includeDisabled: true,
        });
    const normalizedConfig = normalizePluginsConfig(params.config?.plugins);
    const entries = registry.plugins
        .flatMap((plugin) => {
        if (params.origin && plugin.origin !== params.origin) {
            return [];
        }
        if (onlyPluginIdSet && !onlyPluginIdSet.has(plugin.id)) {
            return [];
        }
        if (!passesManifestOwnerBasePolicy({
            plugin,
            normalizedConfig,
            allowRestrictiveAllowlistBypass: params.allowRestrictiveAllowlistBypass,
        })) {
            return [];
        }
        if (params.requireExplicitManifestOwnerTrust &&
            !hasExplicitActivationPlannerManifestOwnerTrust({
                plugin,
                normalizedConfig,
            })) {
            return [];
        }
        const reasons = listManifestActivationTriggerReasons(plugin, params.trigger);
        if (reasons.length === 0) {
            return [];
        }
        return [
            {
                pluginId: plugin.id,
                origin: plugin.origin,
                reasons,
            },
        ];
    })
        .toSorted((left, right) => left.pluginId.localeCompare(right.pluginId));
    return {
        trigger: params.trigger,
        pluginIds: uniqueStrings(entries.map((entry) => entry.pluginId)),
        entries,
        diagnostics: registry.diagnostics,
    };
}
/** Convenience wrapper for callers that only need plugin ids from the activation plan. */
export function resolveManifestActivationPluginIds(params) {
    return [...resolveManifestActivationPlan(params).pluginIds];
}
function hasExplicitActivationPlannerManifestOwnerTrust(params) {
    // plugins.load.paths is already an operator-selected trust boundary. Keep
    // the trust local to planner callers so setup-only channel imports retain
    // their stricter scoped-import policy.
    return (isBundledManifestOwner(params.plugin) ||
        params.plugin.origin === "config" ||
        hasExplicitManifestOwnerTrust({
            plugin: params.plugin,
            normalizedConfig: params.normalizedConfig,
        }));
}
function listManifestActivationTriggerReasons(plugin, trigger) {
    switch (trigger.kind) {
        case "command":
            return listCommandTriggerReasons(plugin, normalizeCommandId(trigger.command));
        case "provider":
            return listProviderTriggerReasons(plugin, normalizeProviderId(trigger.provider));
        case "agentHarness":
            return listAgentHarnessTriggerReasons(plugin, normalizeCommandId(trigger.runtime));
        case "channel":
            return listChannelTriggerReasons(plugin, normalizeCommandId(trigger.channel));
        case "route":
            return listRouteTriggerReasons(plugin, normalizeCommandId(trigger.route));
        case "capability":
            return listCapabilityTriggerReasons(plugin, trigger.capability);
    }
    const unreachableTrigger = trigger;
    return unreachableTrigger;
}
function listAgentHarnessTriggerReasons(plugin, runtime) {
    return listHasNormalizedValue(plugin.activation?.onAgentHarnesses, runtime, normalizeCommandId)
        ? ["activation-agent-harness-hint"]
        : [];
}
function listCommandTriggerReasons(plugin, command) {
    return dedupeReasons([
        listHasNormalizedValue(plugin.activation?.onCommands, command, normalizeCommandId)
            ? "activation-command-hint"
            : null,
        listHasNormalizedValue(plugin.cliCommands?.map((descriptor) => descriptor.name), command, normalizeCommandId)
            ? "manifest-cli-command-owner"
            : null,
        listHasNormalizedValue((plugin.commandAliases ?? []).flatMap((alias) => alias.cliCommand ?? alias.name), command, normalizeCommandId)
            ? "manifest-command-alias"
            : null,
    ]);
}
function listProviderTriggerReasons(plugin, provider) {
    return dedupeReasons([
        listHasNormalizedValue(plugin.activation?.onProviders, provider, normalizeProviderId)
            ? "activation-provider-hint"
            : null,
        listHasNormalizedValue(plugin.providers, provider, normalizeProviderId)
            ? "manifest-provider-owner"
            : null,
        listHasNormalizedValue(plugin.setup?.providers?.map((setupProvider) => setupProvider.id), provider, normalizeProviderId)
            ? "manifest-setup-provider-owner"
            : null,
    ]);
}
function listChannelTriggerReasons(plugin, channel) {
    return dedupeReasons([
        listHasNormalizedValue(plugin.activation?.onChannels, channel, normalizeCommandId)
            ? "activation-channel-hint"
            : null,
        listHasNormalizedValue(plugin.channels, channel, normalizeCommandId)
            ? "manifest-channel-owner"
            : null,
    ]);
}
function listRouteTriggerReasons(plugin, route) {
    return listHasNormalizedValue(plugin.activation?.onRoutes, route, normalizeCommandId)
        ? ["activation-route-hint"]
        : [];
}
function listCapabilityTriggerReasons(plugin, capability) {
    switch (capability) {
        case "provider":
            return dedupeReasons([
                plugin.activation?.onCapabilities?.includes(capability)
                    ? "activation-capability-hint"
                    : null,
                hasValues(plugin.activation?.onProviders) ? "activation-provider-hint" : null,
                hasValues(plugin.providers) ? "manifest-provider-owner" : null,
                hasValues(plugin.setup?.providers) ? "manifest-setup-provider-owner" : null,
            ]);
        case "channel":
            return dedupeReasons([
                plugin.activation?.onCapabilities?.includes(capability)
                    ? "activation-capability-hint"
                    : null,
                hasValues(plugin.activation?.onChannels) ? "activation-channel-hint" : null,
                hasValues(plugin.channels) ? "manifest-channel-owner" : null,
            ]);
        case "tool":
            return dedupeReasons([
                plugin.activation?.onCapabilities?.includes(capability)
                    ? "activation-capability-hint"
                    : null,
                hasValues(plugin.contracts?.tools) ? "manifest-tool-contract" : null,
            ]);
        case "hook":
            return dedupeReasons([
                plugin.activation?.onCapabilities?.includes(capability)
                    ? "activation-capability-hint"
                    : null,
                hasValues(plugin.hooks) ? "manifest-hook-owner" : null,
            ]);
    }
    const unreachableCapability = capability;
    return unreachableCapability;
}
function listHasNormalizedValue(values, expected, normalize) {
    return values?.some((value) => normalize(value) === expected) ?? false;
}
function hasValues(values) {
    return (values?.length ?? 0) > 0;
}
function dedupeReasons(reasons) {
    return [
        ...new Set(reasons.filter((reason) => Boolean(reason))),
    ];
}
function normalizeCommandId(value) {
    return normalizeOptionalLowercaseString(value) ?? "";
}
