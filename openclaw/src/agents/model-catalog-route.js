/** Projects physical catalog rows for browse/presentation; never runtime execution. */
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { resolveMergedModelProviderConfig, resolveMergedModelProviderModels, } from "../config/model-provider-config.js";
import { PREPARED_THINKING_POLICY, } from "../plugins/provider-thinking-catalog.js";
import { splitTrailingAuthProfile } from "./model-ref-profile.js";
function normalizeExactModelId(value) {
    return splitTrailingAuthProfile(value).model.trim().toLowerCase();
}
/** Reads explicit logical capability overrides without re-resolving auth. */
export function resolveConfiguredModelCatalogOverrides(params) {
    const provider = normalizeProviderId(params.entry.provider);
    const providerConfig = resolveMergedModelProviderConfig(params.cfg, provider);
    if (!providerConfig) {
        return undefined;
    }
    const configuredIdentity = params.policy?.resolveIdentity(params.entry);
    const normalizeConfiguredModelId = (modelId) => params.policy?.resolveIdentity({ provider: params.entry.provider, id: modelId })?.key ??
        normalizeExactModelId(modelId);
    const model = resolveMergedModelProviderModels({
        models: providerConfig.models,
        normalizeModelId: normalizeConfiguredModelId,
    }).get(configuredIdentity?.key ?? normalizeExactModelId(params.entry.id));
    const overrides = {
        ...(model?.name ? { name: model.name } : {}),
        ...(model?.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
        ...(model?.contextTokens !== undefined ? { contextTokens: model.contextTokens } : {}),
        ...(model?.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
        ...(model?.reasoning !== undefined ? { configuredReasoning: model.reasoning } : {}),
        ...(model?.thinkingLevelMap ? { thinkingLevelMap: model.thinkingLevelMap } : {}),
        ...(model?.input !== undefined ? { input: model.input } : {}),
    };
    return Object.keys(overrides).length > 0 ? overrides : undefined;
}
function sameLogicalModel(a, identity, policy) {
    return policy.resolveIdentity(a)?.key === identity.key;
}
function logicalIdentity(entry, id, name, lifecycleEntry = entry) {
    return {
        id,
        name: name ?? id,
        provider: entry.provider,
        ...(entry.alias ? { alias: entry.alias } : {}),
        ...(lifecycleEntry.providerOrder !== undefined
            ? { providerOrder: lifecycleEntry.providerOrder }
            : {}),
        ...(lifecycleEntry.status ? { status: lifecycleEntry.status } : {}),
        ...(lifecycleEntry.statusReason ? { statusReason: lifecycleEntry.statusReason } : {}),
        ...(lifecycleEntry.replaces ? { replaces: lifecycleEntry.replaces } : {}),
        ...(lifecycleEntry.replacedBy ? { replacedBy: lifecycleEntry.replacedBy } : {}),
    };
}
function applyLogicalOverrides(entry, overrides) {
    return overrides ? { ...entry, ...overrides } : entry;
}
/** Finds the exact physical row that supplied a selected provider route. */
export function findModelCatalogRouteDonor(params) {
    const identity = params.policy.resolveIdentity(params.entry);
    const physicalDonor = identity
        ? params.catalog?.find((candidate) => sameLogicalModel(candidate, identity, params.policy) &&
            params.policy.matchesRoute(candidate, params.route))
        : undefined;
    if (physicalDonor) {
        return physicalDonor;
    }
    return params.policy.matchesRoute(params.entry, params.route) ? params.entry : undefined;
}
/**
 * Builds one allowlisted logical catalog row.
 *
 * Selected-route capabilities come only from a physical row accepted by the
 * provider-owned matcher. Unresolved managed routes expose identity only.
 * Auth, runtime, request overrides, and other private transport facts never
 * enter the returned catalog shape.
 */
export function projectModelCatalogEntryForRoute(params) {
    if (params.projection.kind === "unmanaged") {
        return applyLogicalOverrides(params.entry, params.overrides);
    }
    const identity = params.projection.policy.resolveIdentity(params.entry) ?? {
        id: splitTrailingAuthProfile(params.entry.id).model,
        key: `${normalizeProviderId(params.entry.provider)}/${normalizeExactModelId(params.entry.id)}`,
    };
    if (params.projection.kind === "unresolved") {
        return applyLogicalOverrides(logicalIdentity(params.entry, identity.id, params.entry.name), params.overrides);
    }
    const { policy, route } = params.projection;
    const donor = findModelCatalogRouteDonor({
        entry: params.entry,
        route,
        policy,
        catalog: params.catalog,
    });
    const projected = logicalIdentity(params.entry, identity.id, donor?.name ?? params.entry.name, donor ?? params.entry);
    // Only the selected physical donor can supply its prepared policy owner.
    const thinkingPolicy = donor?.[PREPARED_THINKING_POLICY];
    return applyLogicalOverrides({
        ...projected,
        api: route.api,
        baseUrl: route.baseUrl,
        ...(donor?.contextWindow !== undefined ? { contextWindow: donor.contextWindow } : {}),
        ...(donor?.contextTokens !== undefined ? { contextTokens: donor.contextTokens } : {}),
        ...(donor?.reasoning !== undefined ? { reasoning: donor.reasoning } : {}),
        ...(donor?.thinkingLevelMap ? { thinkingLevelMap: donor.thinkingLevelMap } : {}),
        ...(donor?.thinkingPolicyProvider
            ? { thinkingPolicyProvider: donor.thinkingPolicyProvider }
            : {}),
        ...(thinkingPolicy !== undefined ? { [PREPARED_THINKING_POLICY]: thinkingPolicy } : {}),
        ...(donor?.input !== undefined ? { input: donor.input } : {}),
    }, params.overrides);
}
