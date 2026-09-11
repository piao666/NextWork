import { expectDefined } from "@openclaw/normalization-core";
// Provider flow runtime helpers load provider setup behavior behind runtime imports.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import * as providerWizard from "../plugins/provider-wizard.js";
import * as providersRuntime from "../plugins/providers.runtime.js";
import { sortFlowContributionsByLabel } from "./types.js";
function resolveProviderDocsById(params) {
    return new Map(providersRuntime
        .resolvePluginProvidersCore({
        config: params?.config,
        workspaceDir: params?.workspaceDir,
        env: params?.env,
        mode: "setup",
    })
        .filter((provider) => Boolean(normalizeOptionalString(provider.docsPath)))
        .map((provider) => [provider.id, normalizeOptionalString(provider.docsPath)]));
}
/** Resolves provider model-picker options without exposing contribution metadata. */
export function resolveProviderModelPickerFlowEntries(params) {
    return resolveProviderModelPickerFlowContributions(params).map((contribution) => contribution.option);
}
/** Resolves provider model-picker contributions with docs metadata for setup UIs. */
export function resolveProviderModelPickerFlowContributions(params) {
    const docsByProvider = resolveProviderDocsById(params ?? {});
    return sortFlowContributionsByLabel(providerWizard.resolveProviderModelPickerEntries(params ?? {}).map((entry) => {
        const providerId = entry.value.startsWith("provider-plugin:")
            ? expectDefined(entry.value.slice("provider-plugin:".length).split(":").at(0), "provider id")
            : entry.value;
        const docsPath = docsByProvider.get(providerId);
        // Provider-plugin values encode plugin/provider in the option value; docs attach by provider id.
        return {
            id: `provider:model-picker:${entry.value}`,
            kind: "provider",
            surface: "model-picker",
            providerId,
            option: {
                value: entry.value,
                label: entry.label,
                ...(entry.hint ? { hint: entry.hint } : {}),
                ...(docsPath ? { docs: { path: docsPath } } : {}),
            },
            source: "runtime",
        };
    }));
}
