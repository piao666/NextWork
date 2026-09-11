import { resolveBundledCompatActivationInputs } from "./activation-context.js";
import { resolveEffectivePluginActivationState } from "./config-state.js";
import { isPluginEnabledByDefaultForPlatform } from "./default-enablement.js";
import { loadManifestContractSnapshot } from "./manifest-contract-eligibility.js";
import { createPluginIdScopeSet } from "./plugin-scope.js";
/** Lists bundled plugin ids with a non-empty contract contribution in a manifest snapshot. */
function listBundledManifestContractPluginIds(params) {
    const onlyPluginIdSet = createPluginIdScopeSet(params.onlyPluginIds);
    return params.plugins
        .filter((plugin) => plugin.origin === "bundled" &&
        (!onlyPluginIdSet || onlyPluginIdSet.has(plugin.id)) &&
        (plugin.contracts?.[params.contract]?.length ?? 0) > 0)
        .map((plugin) => plugin.id)
        .toSorted((left, right) => left.localeCompare(right));
}
/** Applies config activation and compatibility rules before returning bundled contract owners. */
export function resolveEnabledBundledManifestContractPlugins(params) {
    if (params.config?.plugins?.enabled === false) {
        return [];
    }
    let manifestRecords = params.manifestRecords;
    const loadManifestRecords = () => {
        manifestRecords ??= loadManifestContractSnapshot({
            config: params.config,
            workspaceDir: params.workspaceDir,
            env: params.env,
        }).plugins;
        return manifestRecords;
    };
    const activation = resolveBundledCompatActivationInputs({
        rawConfig: params.config,
        env: params.env,
        workspaceDir: params.workspaceDir,
        onlyPluginIds: params.onlyPluginIds,
        applyAutoEnable: true,
        resolveBundledPluginIds: (compatParams) => listBundledManifestContractPluginIds({
            plugins: loadManifestRecords(),
            contract: params.contract,
            onlyPluginIds: compatParams.onlyPluginIds,
        }),
    });
    const onlyPluginIdSet = createPluginIdScopeSet(params.onlyPluginIds);
    return loadManifestRecords().filter((plugin) => {
        if (plugin.origin !== "bundled" ||
            (onlyPluginIdSet && !onlyPluginIdSet.has(plugin.id)) ||
            (plugin.contracts?.[params.contract]?.length ?? 0) === 0) {
            return false;
        }
        return resolveEffectivePluginActivationState({
            id: plugin.id,
            origin: plugin.origin,
            config: activation.normalized,
            rootConfig: activation.config,
            enabledByDefault: isPluginEnabledByDefaultForPlatform(plugin),
            activationSource: activation.activationSource,
        }).enabled;
    });
}
