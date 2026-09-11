import { resolveManifestContractOwnerPluginId } from "../../plugins/plugin-registry.js";
import { getActiveSecretsRuntimeConfigSnapshot } from "../../secrets/runtime-state.js";
import { getActiveRuntimeWebToolsMetadataFromState } from "../../secrets/runtime-web-tools-state.js";
function resolveConfiguredWebProviderId(config, kind) {
    const provider = config?.tools?.web?.[kind]?.provider;
    return typeof provider === "string" ? provider.trim().toLowerCase() : "";
}
function resolveRuntimeWebProviderId(metadata) {
    return metadata?.selectedProvider ?? metadata?.providerConfigured ?? "";
}
function shouldPreferRuntimeProviders(params) {
    // Agent-side web_search must use the live runtime registry; runWebSearch
    // applies manifest ownership only as a load-scope hint after that.
    if (!params.providerSelectionId || params.kind === "search") {
        return true;
    }
    // Built-in providers are handled by core; plugin-owned selections should route through plugins.
    return !resolveManifestContractOwnerPluginId({
        contract: "webFetchProviders",
        value: params.providerSelectionId,
        origin: "bundled",
        config: params.config,
    });
}
function resolveWebToolRuntimeContext(params) {
    const activeWebTools = params.lateBindRuntimeConfig === true ? getActiveRuntimeWebToolsMetadataFromState() : null;
    // Late-bound metadata wins over constructor-captured metadata for long-lived tool instances.
    const runtimeMetadata = (activeWebTools?.[params.kind] ?? params.capturedRuntimeMetadata);
    const config = params.lateBindRuntimeConfig === true
        ? (getActiveSecretsRuntimeConfigSnapshot()?.config ?? params.capturedConfig)
        : params.capturedConfig;
    const providerSelectionId = resolveRuntimeWebProviderId(runtimeMetadata) ||
        resolveConfiguredWebProviderId(config, params.kind);
    return {
        config,
        preferRuntimeProviders: shouldPreferRuntimeProviders({
            config,
            kind: params.kind,
            providerSelectionId,
        }),
        providerSelectionId,
        runtimeMetadata,
    };
}
/** Resolves runtime provider context for the web_search tool. */
export function resolveWebSearchToolRuntimeContext(params) {
    const resolved = resolveWebToolRuntimeContext({
        capturedConfig: params.config,
        capturedRuntimeMetadata: params.runtimeWebSearch,
        kind: "search",
        lateBindRuntimeConfig: params.lateBindRuntimeConfig,
    });
    return {
        config: resolved.config,
        preferRuntimeProviders: resolved.preferRuntimeProviders,
        providerSelectionId: resolved.providerSelectionId,
        runtimeWebSearch: resolved.runtimeMetadata,
    };
}
/** Resolves runtime provider context for the web_fetch tool. */
export function resolveWebFetchToolRuntimeContext(params) {
    const resolved = resolveWebToolRuntimeContext({
        capturedConfig: params.config,
        capturedRuntimeMetadata: params.runtimeWebFetch,
        kind: "fetch",
        lateBindRuntimeConfig: params.lateBindRuntimeConfig,
    });
    return {
        config: resolved.config,
        preferRuntimeProviders: resolved.preferRuntimeProviders,
        providerSelectionId: resolved.providerSelectionId,
        runtimeWebFetch: resolved.runtimeMetadata,
    };
}
