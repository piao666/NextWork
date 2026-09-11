// Normalizes talk-mode config for voice and channel interactions.
import { findNormalizedProviderKey } from "@openclaw/model-catalog-core/provider-id";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeFastMode, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { normalizeThinkLevel } from "../auto-reply/thinking.shared.js";
import { isBlockedObjectKey } from "../infra/prototype-keys.js";
import { coerceSecretRef } from "./types.secrets.js";
function normalizeTalkSecretInput(value) {
    if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }
    return coerceSecretRef(value) ?? undefined;
}
function normalizeSilenceTimeoutMs(value) {
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
        return undefined;
    }
    return value;
}
function normalizeVadThreshold(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
        return undefined;
    }
    return value;
}
function normalizePositiveInteger(value) {
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
        return undefined;
    }
    return value;
}
function normalizeNonNegativeInteger(value) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
        return undefined;
    }
    return value;
}
function normalizeTalkProviderConfig(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const provider = {};
    for (const [key, raw] of Object.entries(value)) {
        if (raw === undefined) {
            continue;
        }
        if (key === "apiKey") {
            const normalized = normalizeTalkSecretInput(raw);
            if (normalized !== undefined) {
                provider.apiKey = normalized;
            }
            continue;
        }
        provider[key] = raw;
    }
    return provider;
}
function normalizeTalkProviders(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const providers = {};
    for (const [rawProviderId, providerConfig] of Object.entries(value)) {
        const providerId = normalizeOptionalString(rawProviderId);
        if (!providerId) {
            continue;
        }
        const normalizedProvider = normalizeTalkProviderConfig(providerConfig);
        if (!normalizedProvider) {
            continue;
        }
        providers[providerId] = {
            ...providers[providerId],
            ...normalizedProvider,
        };
    }
    return Object.keys(providers).length > 0 ? providers : undefined;
}
function normalizeTalkRealtimeConfig(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const source = value;
    const normalized = {};
    const provider = normalizeOptionalString(source.provider);
    if (provider) {
        normalized.provider = provider;
    }
    const providers = normalizeTalkProviders(source.providers);
    if (providers) {
        normalized.providers = providers;
    }
    const model = normalizeOptionalString(source.model);
    if (model) {
        normalized.model = model;
    }
    const speakerVoice = normalizeOptionalString(source.speakerVoice);
    const speakerVoiceId = normalizeOptionalString(source.speakerVoiceId);
    if (speakerVoice) {
        normalized.speakerVoice = speakerVoice;
    }
    if (speakerVoiceId) {
        normalized.speakerVoiceId = speakerVoiceId;
    }
    const instructions = normalizeOptionalString(source.instructions);
    if (instructions) {
        normalized.instructions = instructions;
    }
    if (source.mode === "realtime" || source.mode === "stt-tts" || source.mode === "transcription") {
        normalized.mode = source.mode;
    }
    if (source.transport === "webrtc" ||
        source.transport === "provider-websocket" ||
        source.transport === "gateway-relay" ||
        source.transport === "managed-room") {
        normalized.transport = source.transport;
    }
    const vadThreshold = normalizeVadThreshold(source.vadThreshold);
    if (vadThreshold !== undefined) {
        normalized.vadThreshold = vadThreshold;
    }
    const silenceDurationMs = normalizePositiveInteger(source.silenceDurationMs);
    if (silenceDurationMs !== undefined) {
        normalized.silenceDurationMs = silenceDurationMs;
    }
    const prefixPaddingMs = normalizeNonNegativeInteger(source.prefixPaddingMs);
    if (prefixPaddingMs !== undefined) {
        normalized.prefixPaddingMs = prefixPaddingMs;
    }
    const reasoningEffort = normalizeOptionalString(source.reasoningEffort);
    if (reasoningEffort) {
        normalized.reasoningEffort = reasoningEffort;
    }
    if (source.brain === "agent-consult" ||
        source.brain === "direct-tools" ||
        source.brain === "none") {
        normalized.brain = source.brain;
    }
    if (source.consultRouting === "provider-direct" ||
        source.consultRouting === "force-agent-consult") {
        normalized.consultRouting = source.consultRouting;
    }
    return Object.keys(normalized).length > 0 ? normalized : undefined;
}
function activeProviderFromTalk(talk) {
    const providerIds = Object.keys(talk.providers ?? {});
    const provider = normalizeOptionalString(talk.provider ?? (providerIds.length === 1 ? providerIds[0] : undefined));
    if (!provider || isBlockedObjectKey(provider.toLowerCase())) {
        return undefined;
    }
    return talk.providers ? findNormalizedProviderKey(talk.providers, provider) : provider;
}
/** Resolve the explicitly selected or sole authored Talk speech provider. */
export function resolveConfiguredTalkSpeechProviderId(config) {
    return config.talk ? activeProviderFromTalk(config.talk) : undefined;
}
/** Resolve the explicitly selected or sole authored Talk realtime provider. */
export function resolveConfiguredTalkRealtimeProviderId(config) {
    return config.talk?.realtime ? activeProviderFromTalk(config.talk.realtime) : undefined;
}
/**
 * Normalize persisted Talk config into the canonical provider/providers shape.
 * Legacy flat provider fields are ignored here so core config stays provider-agnostic.
 */
export function normalizeTalkSection(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const source = value;
    const normalized = {};
    const agentId = normalizeOptionalString(source.agentId);
    if (agentId) {
        normalized.agentId = agentId;
    }
    const speechLocale = normalizeOptionalString(source.speechLocale);
    if (speechLocale) {
        normalized.speechLocale = speechLocale;
    }
    if (typeof source.interruptOnSpeech === "boolean") {
        normalized.interruptOnSpeech = source.interruptOnSpeech;
    }
    const consultThinkingLevel = normalizeThinkLevel(normalizeOptionalString(source.consultThinkingLevel));
    if (consultThinkingLevel) {
        normalized.consultThinkingLevel = consultThinkingLevel;
    }
    const rawConsultFastMode = source.consultFastMode;
    const consultFastMode = typeof rawConsultFastMode === "boolean" || typeof rawConsultFastMode === "string"
        ? normalizeFastMode(rawConsultFastMode)
        : undefined;
    if (typeof consultFastMode === "boolean") {
        normalized.consultFastMode = consultFastMode;
    }
    const silenceTimeoutMs = normalizeSilenceTimeoutMs(source.silenceTimeoutMs);
    if (silenceTimeoutMs !== undefined) {
        normalized.silenceTimeoutMs = silenceTimeoutMs;
    }
    const providers = normalizeTalkProviders(source.providers);
    const realtime = normalizeTalkRealtimeConfig(source.realtime);
    const provider = normalizeOptionalString(source.provider);
    if (providers) {
        normalized.providers = providers;
    }
    if (realtime) {
        normalized.realtime = realtime;
    }
    if (provider) {
        normalized.provider = provider;
    }
    return Object.keys(normalized).length > 0 ? normalized : undefined;
}
/** Return a config copy with `talk` normalized when a valid Talk section is present. */
export function normalizeTalkConfig(config) {
    if (!config.talk) {
        return config;
    }
    const normalizedTalk = normalizeTalkSection(config.talk);
    if (!normalizedTalk) {
        return config;
    }
    return {
        ...config,
        talk: normalizedTalk,
    };
}
/**
 * Resolve the single active Talk speech provider and its provider-owned config.
 * Ambiguous multi-provider config stays unresolved until `talk.provider` names one.
 */
export function resolveActiveTalkProviderConfig(talk) {
    const selectedProvider = resolveConfiguredTalkSpeechProviderId({ talk });
    if (!selectedProvider || !talk) {
        return undefined;
    }
    const normalizedTalk = normalizeTalkSection(talk);
    const provider = findNormalizedProviderKey(normalizedTalk?.providers, selectedProvider) ?? selectedProvider;
    return {
        provider,
        config: normalizedTalk?.providers?.[provider] ?? {},
    };
}
/**
 * Build the gateway `talk.config` payload from canonical Talk config.
 * The response includes canonical provider data plus the resolved provider when selection is unambiguous.
 */
export function buildTalkConfigResponse(normalized) {
    if (!normalized) {
        return undefined;
    }
    const payload = {};
    if (typeof normalized?.agentId === "string") {
        payload.agentId = normalized.agentId;
    }
    if (typeof normalized?.interruptOnSpeech === "boolean") {
        payload.interruptOnSpeech = normalized.interruptOnSpeech;
    }
    if (typeof normalized?.silenceTimeoutMs === "number") {
        payload.silenceTimeoutMs = normalized.silenceTimeoutMs;
    }
    if (typeof normalized?.consultThinkingLevel === "string") {
        payload.consultThinkingLevel = normalized.consultThinkingLevel;
    }
    if (typeof normalized?.consultFastMode === "boolean") {
        payload.consultFastMode = normalized.consultFastMode;
    }
    if (typeof normalized?.speechLocale === "string") {
        payload.speechLocale = normalized.speechLocale;
    }
    if (normalized?.providers && Object.keys(normalized.providers).length > 0) {
        payload.providers = normalized.providers;
    }
    if (normalized?.realtime && Object.keys(normalized.realtime).length > 0) {
        payload.realtime = normalized.realtime;
    }
    const resolved = resolveActiveTalkProviderConfig(normalized);
    const activeProvider = resolved?.provider;
    if (activeProvider) {
        payload.provider = activeProvider;
    }
    if (resolved) {
        payload.resolved = resolved;
    }
    return Object.keys(payload).length > 0 ? payload : undefined;
}
