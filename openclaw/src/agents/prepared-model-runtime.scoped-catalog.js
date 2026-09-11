import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { resolveUsableAgentCredentialModes } from "./agent-auth-credentials.js";
import { resolveAmbientAgentCredentialsForDiscovery } from "./agent-auth-discovery.js";
import { prepareImplicitProviderStaticCatalog } from "./models-config.providers.implicit.js";
import { prepareAgentCatalogSource, prepareWorkspaceBuildGroup, } from "./prepared-model-runtime.facts.js";
import { prepareFullCatalogFacts } from "./prepared-model-runtime.full-catalog.js";
import { listPreparedSyntheticAuthProviderRefs, resolvePreparedSyntheticAuth, } from "./prepared-model-runtime.synthetic-auth.js";
async function prepareScopedReadOnlyModelCatalogWithMode(input, providerDiscoveryProviderIds, catalogMode) {
    const scopedInput = input.readOnly ? input : { ...input, readOnly: true };
    const { agentFacts, pluginGeneration } = await prepareWorkspaceBuildGroup([scopedInput], catalogMode, { providerDiscoveryProviderIds });
    const agentFactsForInput = agentFacts[0];
    if (!agentFactsForInput) {
        throw new Error("scoped prepared model catalog facts are missing");
    }
    const catalogSource = await prepareAgentCatalogSource(agentFactsForInput, pluginGeneration, catalogMode, false, catalogMode === "live" ? { providerDiscoveryProviderIds } : {});
    return (await prepareFullCatalogFacts(agentFactsForInput, pluginGeneration, catalogMode, catalogSource)).modelCatalog;
}
/** Resolves provider-scoped, secret-free auth modes without live model discovery. */
export async function prepareScopedReadOnlyModelAuthModes(input, providerDiscoveryProviderIds, pluginMetadataSnapshot) {
    const providerIds = [
        ...new Set(providerDiscoveryProviderIds.map(normalizeProviderId).filter(Boolean)),
    ];
    const providers = (await prepareImplicitProviderStaticCatalog({
        config: input.config,
        env: input.env,
        pluginMetadataSnapshot,
        providerDiscoveryProviderIds: providerIds,
        staticCatalogProviderIds: providerIds,
        ...(input.workspaceDir ? { workspaceDir: input.workspaceDir } : {}),
    })).providers ?? [];
    const credentials = resolveAmbientAgentCredentialsForDiscovery({
        config: input.config,
        env: input.env,
        authoritativeSyntheticAuthProviderRefs: pluginMetadataSnapshot.owners.cliBackends.keys(),
        syntheticAuthProviderRefs: listPreparedSyntheticAuthProviderRefs(providers),
        resolveSyntheticAuth: (provider) => resolvePreparedSyntheticAuth({ config: input.config, provider, providers }),
        ...(input.workspaceDir ? { workspaceDir: input.workspaceDir } : {}),
    });
    const modes = resolveUsableAgentCredentialModes(credentials);
    const scoped = {};
    for (const provider of providerIds) {
        if (modes[provider]) {
            scoped[provider] = modes[provider];
        }
    }
    return scoped;
}
/** Builds a request-scoped read-only catalog without executing live provider discovery. */
export function prepareScopedReadOnlyModelCatalog(input, providerDiscoveryProviderIds) {
    return prepareScopedReadOnlyModelCatalogWithMode(input, providerDiscoveryProviderIds, "static");
}
/** Builds a request-scoped read-only catalog with live discovery for selected providers. */
export function prepareScopedReadOnlyLiveModelCatalog(input, providerDiscoveryProviderIds) {
    return prepareScopedReadOnlyModelCatalogWithMode(input, providerDiscoveryProviderIds, "live");
}
