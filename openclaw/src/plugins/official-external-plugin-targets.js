// Lightweight static projections for deciding whether plugin repair can be skipped.
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { BUNDLED_OFFICIAL_EXTERNAL_PLUGIN_CATALOG_ENTRIES } from "./official-external-plugin-bundled-catalogs.js";
const STATIC_ENTRIES = BUNDLED_OFFICIAL_EXTERNAL_PLUGIN_CATALOG_ENTRIES;
function normalizeIds(values) {
    return new Set([...values]
        .map((value) => normalizeOptionalLowercaseString(value))
        .filter((value) => Boolean(value)));
}
function envHasAny(env, names) {
    return names?.some((name) => Boolean(env[name]?.trim())) ?? false;
}
function envHasChannelCandidate(env, channel) {
    const allOf = channel?.configuredState?.env?.allOf ?? [];
    const anyOf = channel?.configuredState?.env?.anyOf ?? [];
    return envHasAny(env, [...(channel?.envVars ?? []), ...allOf, ...anyOf]);
}
export function hasOfficialExternalProviderTarget(params) {
    const providerIds = normalizeIds(params.providerIds);
    return STATIC_ENTRIES.some((entry) => entry.openclaw?.providers?.some((provider) => envHasAny(params.env, provider.envVars) ||
        [provider.id, ...(provider.aliases ?? [])].some((providerId) => {
            const normalized = normalizeOptionalLowercaseString(providerId);
            return normalized ? providerIds.has(normalized) : false;
        })));
}
export function hasOfficialExternalContractTarget(params) {
    const providerIds = normalizeIds(params.providerIds);
    if (providerIds.size === 0) {
        return false;
    }
    return STATIC_ENTRIES.some((entry) => entry.openclaw?.contracts?.[params.contract]?.some((providerId) => {
        const normalized = normalizeOptionalLowercaseString(providerId);
        return normalized ? providerIds.has(normalized) : false;
    }));
}
export function hasOfficialExternalWebContractEnvTarget(params) {
    return STATIC_ENTRIES.some((entry) => {
        const manifest = entry.openclaw;
        const contractIds = normalizeIds(manifest?.contracts?.[params.contract] ?? []);
        return manifest?.webSearchProviders?.some((provider) => {
            const providerId = normalizeOptionalLowercaseString(provider.id);
            return Boolean(providerId && contractIds.has(providerId) && envHasAny(params.env, provider.envVars));
        });
    });
}
export function hasOfficialExternalChannelTarget(params) {
    const channels = isRecord(params.config.channels) ? params.config.channels : undefined;
    return STATIC_ENTRIES.some((entry) => {
        const channel = entry.openclaw?.channel;
        const channelId = normalizeOptionalLowercaseString(channel?.id);
        if (!channelId) {
            return false;
        }
        const channelConfig = channels?.[channelId];
        return ((isRecord(channelConfig) && channelConfig.enabled !== false) ||
            envHasChannelCandidate(params.env, channel));
    });
}
export function hasOfficialExternalWebSearchTarget(params) {
    const configuredId = normalizeOptionalLowercaseString(params.providerId);
    return STATIC_ENTRIES.some((entry) => entry.openclaw?.webSearchProviders?.some((provider) => {
        const providerId = normalizeOptionalLowercaseString(provider.id);
        return ((configuredId !== undefined && providerId === configuredId) ||
            envHasAny(params.env, provider.envVars));
    }));
}
