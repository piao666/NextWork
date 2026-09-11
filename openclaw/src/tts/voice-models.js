// Voice model catalog helpers shared by TTS and realtime voice plugins.
import { parseModelCatalogRef } from "@openclaw/model-catalog-core/model-catalog-refs";
import { normalizeOptionalString as normalizeString } from "@openclaw/normalization-core/string-coerce";
function normalizeLowercaseString(value) {
    return normalizeString(value)?.toLowerCase();
}
function normalizeTimeoutMs(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0
        ? Math.floor(value)
        : undefined;
}
function parseVoiceModelRef(value) {
    const parsed = typeof value === "string" ? parseModelCatalogRef(value) : null;
    return parsed ? { provider: parsed.provider, model: parsed.modelId } : undefined;
}
function sameProvider(left, right) {
    const normalizedLeft = normalizeLowercaseString(left);
    return Boolean(normalizedLeft && normalizedLeft === normalizeLowercaseString(right));
}
/** Match provider ids case-insensitively across canonical id and aliases. */
export function providerMatchesId(provider, providerId) {
    return (sameProvider(provider.id, providerId) ||
        (provider.aliases ?? []).some((alias) => sameProvider(alias, providerId)));
}
/** Find the provider metadata for a configured provider id or alias. */
function findVoiceModelProvider(params) {
    return params.providers.find((provider) => providerMatchesId(provider, params.providerId));
}
/** Return true when a provider advertises the requested model. */
export function voiceProviderSupportsModel(provider, model) {
    if (!provider) {
        return false;
    }
    const normalizedModel = normalizeString(model);
    return [provider.defaultModel, ...(provider.models ?? [])].some((candidate) => normalizeString(candidate) === normalizedModel);
}
/** Parse primary/fallback voice model refs from config. */
export function resolveVoiceModelRefs(config) {
    const voiceModel = config;
    if (typeof voiceModel === "string") {
        const parsed = parseVoiceModelRef(voiceModel);
        return parsed ? [parsed] : [];
    }
    if (typeof voiceModel !== "object" || voiceModel === null || Array.isArray(voiceModel)) {
        return [];
    }
    const timeoutMs = normalizeTimeoutMs(voiceModel.timeoutMs);
    const refs = [];
    const addRef = (value) => {
        const parsed = parseVoiceModelRef(value);
        if (parsed) {
            refs.push({ ...parsed, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
        }
    };
    addRef(voiceModel.primary);
    if (Array.isArray(voiceModel.fallbacks)) {
        for (const fallback of voiceModel.fallbacks) {
            addRef(fallback);
        }
    }
    return refs;
}
/** Resolve configured voice model refs that are supported by known providers. */
export function resolveSupportedVoiceModelRefs(params) {
    return resolveVoiceModelRefs(params.config).flatMap((ref) => {
        const provider = findVoiceModelProvider({
            providers: params.providers,
            providerId: ref.provider,
        });
        if (!provider || (params.providerId && !providerMatchesId(provider, params.providerId))) {
            return [];
        }
        return voiceProviderSupportsModel(provider, ref.model)
            ? [{ ...ref, provider: provider.id }]
            : [];
    });
}
/** Build ordered provider candidates from primary provider plus voice-model fallbacks. */
export function resolveVoiceProviderCandidates(params) {
    const primary = findVoiceModelProvider({ providers: params.providers, providerId: params.primaryProvider })
        ?.id ?? params.primaryProvider;
    const candidates = [];
    const seenProviders = new Set();
    const addCandidate = (candidate) => {
        candidates.push(candidate);
        seenProviders.add(candidate.provider);
    };
    const refs = resolveSupportedVoiceModelRefs({
        config: params.voiceModelConfig,
        providers: params.providers,
    });
    const primaryRefs = refs.filter((ref) => ref.provider === primary);
    for (const voiceModel of primaryRefs) {
        addCandidate({ provider: primary, voiceModel });
    }
    if (primaryRefs.length === 0) {
        addCandidate({ provider: primary });
    }
    for (const voiceModel of refs) {
        if (voiceModel.provider !== primary) {
            addCandidate({ provider: voiceModel.provider, voiceModel });
        }
    }
    for (const provider of params.providers) {
        if (!seenProviders.has(provider.id)) {
            addCandidate({ provider: provider.id });
        }
    }
    return candidates;
}
/** Resolve only the primary provider candidate for direct synthesis paths. */
export function resolvePrimaryVoiceProviderCandidate(params) {
    const provider = findVoiceModelProvider({ providers: params.providers, providerId: params.primaryProvider })
        ?.id ?? params.primaryProvider;
    const voiceModel = resolveSupportedVoiceModelRefs({
        config: params.voiceModelConfig,
        providers: params.providers,
        providerId: provider,
    })[0];
    return voiceModel ? { provider, voiceModel } : { provider };
}
/** Read provider config by configured id, canonical id, or alias. */
export function getVoiceProviderConfig(params) {
    const candidates = [
        normalizeString(params.configuredProviderId),
        params.provider.id,
        ...(params.provider.aliases ?? []),
    ].filter((key) => Boolean(key));
    const configuredKeys = Object.keys(params.providerConfigs);
    for (const candidate of candidates) {
        if (Object.hasOwn(params.providerConfigs, candidate)) {
            return params.providerConfigs[candidate] ?? {};
        }
        const normalizedCandidate = normalizeLowercaseString(candidate);
        const matchingKey = configuredKeys.find((key) => normalizeLowercaseString(key) === normalizedCandidate);
        if (matchingKey) {
            return params.providerConfigs[matchingKey] ?? {};
        }
    }
    return {};
}
