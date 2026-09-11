import { normalizePluginsConfig, resolveEffectiveEnableState } from "../plugins/config-state.js";
import * as providerAuthChoices from "../plugins/provider-auth-choices.js";
import * as providerInstallCatalog from "../plugins/provider-install-catalog.js";
import { sortFlowContributionsByLabel } from "./types.js";
const DEFAULT_PROVIDER_FLOW_SCOPE = "text-inference";
function includesProviderFlowScope(scopes, scope) {
    // Missing scope means the historic text-inference onboarding surface only.
    return (scope === "all" || (scopes ? scopes.includes(scope) : scope === DEFAULT_PROVIDER_FLOW_SCOPE));
}
function resolveInstallCatalogProviderSetupFlowContributions(params) {
    const scope = params?.scope ?? DEFAULT_PROVIDER_FLOW_SCOPE;
    const normalizedPluginsConfig = normalizePluginsConfig(params?.config?.plugins);
    return providerInstallCatalog
        .resolveProviderInstallCatalogEntries({
        ...params,
        includeUntrustedWorkspacePlugins: false,
    })
        .filter((entry) => includesProviderFlowScope(entry.onboardingScopes, scope) &&
        resolveEffectiveEnableState({
            id: entry.pluginId,
            origin: entry.origin,
            config: normalizedPluginsConfig,
            rootConfig: params?.config,
            enabledByDefault: true,
        }).enabled)
        .map((entry) => {
        const groupId = entry.groupId ?? entry.providerId;
        const groupLabel = entry.groupLabel ?? entry.label;
        return Object.assign({
            id: `provider:setup:${entry.choiceId}`,
            kind: `provider`,
            surface: `setup`,
            providerId: entry.providerId,
            pluginId: entry.pluginId,
            option: {
                value: entry.choiceId,
                label: entry.choiceLabel,
                ...(entry.choiceHint ? { hint: entry.choiceHint } : {}),
                ...(entry.assistantPriority !== undefined
                    ? { assistantPriority: entry.assistantPriority }
                    : {}),
                ...(entry.assistantVisibility
                    ? { assistantVisibility: entry.assistantVisibility }
                    : {}),
                group: {
                    id: groupId,
                    label: groupLabel,
                    ...(entry.groupHint ? { hint: entry.groupHint } : {}),
                },
            },
        }, entry.onboardingScopes ? { onboardingScopes: [...entry.onboardingScopes] } : {}, { source: `install-catalog` });
    });
}
function resolveManifestProviderSetupFlowContributions(params) {
    const scope = params?.scope ?? DEFAULT_PROVIDER_FLOW_SCOPE;
    return providerAuthChoices
        .resolveManifestProviderAuthChoices({
        ...params,
        includeUntrustedWorkspacePlugins: false,
    })
        .filter((choice) => includesProviderFlowScope(choice.onboardingScopes, scope))
        .map((choice) => {
        const groupId = choice.groupId ?? choice.providerId;
        const groupLabel = choice.groupLabel ?? choice.choiceLabel;
        return Object.assign({
            id: `provider:setup:${choice.choiceId}`,
            kind: `provider`,
            surface: `setup`,
            providerId: choice.providerId,
            pluginId: choice.pluginId,
            option: {
                value: choice.choiceId,
                label: choice.choiceLabel,
                ...(choice.choiceHint ? { hint: choice.choiceHint } : {}),
                ...(choice.assistantPriority !== undefined
                    ? { assistantPriority: choice.assistantPriority }
                    : {}),
                ...(choice.assistantVisibility
                    ? { assistantVisibility: choice.assistantVisibility }
                    : {}),
                ...(choice.onboardingFeatured ? { onboardingFeatured: true } : {}),
                group: {
                    id: groupId,
                    label: groupLabel,
                    ...(choice.groupHint ? { hint: choice.groupHint } : {}),
                },
            },
        }, choice.onboardingScopes ? { onboardingScopes: [...choice.onboardingScopes] } : {}, { source: `manifest` });
    });
}
export function resolveProviderSetupFlowContributions(params) {
    const scope = params?.scope ?? DEFAULT_PROVIDER_FLOW_SCOPE;
    const manifestContributions = resolveManifestProviderSetupFlowContributions({
        ...params,
        scope,
    });
    const seenOptionValues = new Set(manifestContributions.map((contribution) => contribution.option.value));
    const installCatalogContributions = resolveInstallCatalogProviderSetupFlowContributions({
        ...params,
        scope,
    }).filter((contribution) => !seenOptionValues.has(contribution.option.value));
    return sortFlowContributionsByLabel([...manifestContributions, ...installCatalogContributions]);
}
