// Lightweight TTS settings resolution shared by agent prompts, status, and speech runtime.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { asNonArrayRecord, isRecord } from "../../packages/normalization-core/src/record-coerce.js";
import { normalizeOptionalLowercaseString, normalizeOptionalString, } from "../../packages/normalization-core/src/string-coerce.js";
import { getRuntimeConfigSnapshot, getRuntimeConfigSourceSnapshot, selectApplicableRuntimeConfig, } from "../config/runtime-snapshot.js";
import { resolveConfigDir, resolveUserPath } from "../utils.js";
import { normalizeSpeechProviderId } from "./provider-registry-core.js";
import { withSpeakerSelectionCompat } from "./speaker.js";
import { normalizeTtsAutoMode } from "./tts-auto-mode.js";
import { resolveEffectiveTtsConfig } from "./tts-config.js";
export const DEFAULT_TTS_TIMEOUT_MS = 30000;
const DEFAULT_TTS_MAX_LENGTH = 1500;
const DEFAULT_TTS_SUMMARIZE = true;
const DEFAULT_MAX_TEXT_LENGTH = 4096;
let machinePrefsPathResolver = () => undefined;
export function setTtsMachinePrefsPathResolver(resolver) {
    machinePrefsPathResolver = resolver ?? (() => undefined);
}
function resolveConfiguredTtsAutoMode(raw) {
    return normalizeTtsAutoMode(raw.auto) ?? (raw.enabled ? "always" : "off");
}
export function normalizeConfiguredSpeechProviderId(providerId) {
    const normalized = normalizeSpeechProviderId(providerId);
    if (!normalized) {
        return undefined;
    }
    return normalized === "edge" ? "microsoft" : normalized;
}
export function normalizeTtsPersonaId(personaId) {
    return normalizeOptionalLowercaseString(personaId ?? undefined);
}
function resolveTtsPrefsPathValue(prefsPath) {
    // Scoped agent paths must win over the migrated machine-wide default.
    if (prefsPath?.trim()) {
        return resolveUserPath(prefsPath.trim());
    }
    const envPath = process.env.OPENCLAW_TTS_PREFS?.trim();
    if (envPath) {
        return resolveUserPath(envPath);
    }
    const machinePath = machinePrefsPathResolver()?.trim();
    if (machinePath) {
        return resolveUserPath(machinePath);
    }
    return path.join(resolveConfigDir(process.env), "settings", "tts.json");
}
export function resolveModelOverridePolicy(overrides) {
    const enabled = overrides?.enabled ?? true;
    if (!enabled) {
        return {
            enabled: false,
            allowText: false,
            allowProvider: false,
            allowVoice: false,
            allowModelId: false,
            allowVoiceSettings: false,
            allowNormalization: false,
            allowSeed: false,
        };
    }
    const allow = (value, defaultValue = true) => value ?? defaultValue;
    return {
        enabled: true,
        allowText: allow(overrides?.allowText),
        allowProvider: allow(overrides?.allowProvider, false),
        allowVoice: allow(overrides?.allowVoice),
        allowModelId: allow(overrides?.allowModelId),
        allowVoiceSettings: allow(overrides?.allowVoiceSettings),
        allowNormalization: allow(overrides?.allowNormalization),
        allowSeed: allow(overrides?.allowSeed),
    };
}
export function resolveTtsRuntimeConfig(cfg) {
    return (selectApplicableRuntimeConfig({
        inputConfig: cfg,
        runtimeConfig: getRuntimeConfigSnapshot(),
        runtimeSourceConfig: getRuntimeConfigSourceSnapshot(),
    }) ?? cfg);
}
export function asProviderConfig(value) {
    return withSpeakerSelectionCompat(asNonArrayRecord(value));
}
export function asProviderConfigMap(value) {
    return asNonArrayRecord(value);
}
function normalizeProviderConfigMap(value) {
    const rawMap = asProviderConfigMap(value);
    if (Object.keys(rawMap).length === 0) {
        return undefined;
    }
    const next = {};
    for (const [providerId, providerConfig] of Object.entries(rawMap)) {
        const normalized = normalizeConfiguredSpeechProviderId(providerId) ?? providerId;
        next[normalized] = asProviderConfig(providerConfig);
    }
    return next;
}
function collectTtsPersonas(raw) {
    const rawPersonas = asProviderConfigMap(raw.personas);
    const personas = {};
    for (const [id, value] of Object.entries(rawPersonas)) {
        const normalizedId = normalizeTtsPersonaId(id);
        if (!normalizedId || !isRecord(value)) {
            continue;
        }
        const persona = value;
        personas[normalizedId] = {
            ...persona,
            id: normalizedId,
            provider: normalizeConfiguredSpeechProviderId(persona.provider) ?? persona.provider,
            providers: normalizeProviderConfigMap(persona.providers),
        };
    }
    return personas;
}
function collectDirectProviderConfigEntries(raw) {
    const entries = {};
    const rawProviders = asProviderConfigMap(raw.providers);
    for (const [providerId, value] of Object.entries(rawProviders)) {
        const normalized = normalizeConfiguredSpeechProviderId(providerId) ?? providerId;
        entries[normalized] = asProviderConfig(value);
    }
    const reservedKeys = new Set([
        "auto",
        "enabled",
        "maxTextLength",
        "mode",
        "modelOverrides",
        "persona",
        "personas",
        "prefsPath",
        "provider",
        "providers",
        "summaryModel",
        "timeoutMs",
    ]);
    for (const [key, value] of Object.entries(raw)) {
        if (reservedKeys.has(key)) {
            continue;
        }
        if (!isRecord(value)) {
            continue;
        }
        const normalized = normalizeConfiguredSpeechProviderId(key) ?? key;
        entries[normalized] ??= asProviderConfig(value);
    }
    return entries;
}
export function resolveTtsConfig(cfgInput, contextOrAgentId) {
    const cfg = resolveTtsRuntimeConfig(cfgInput);
    const raw = resolveEffectiveTtsConfig(cfg, contextOrAgentId);
    const providerSource = raw.provider ? "config" : "default";
    const timeoutMs = raw.timeoutMs ?? DEFAULT_TTS_TIMEOUT_MS;
    const timeoutMsSource = raw.timeoutMs === undefined ? "default" : "config";
    return {
        auto: resolveConfiguredTtsAutoMode(raw),
        mode: raw.mode ?? "final",
        provider: normalizeConfiguredSpeechProviderId(raw.provider) ??
            (providerSource === "config" ? (normalizeOptionalLowercaseString(raw.provider) ?? "") : ""),
        providerSource,
        persona: normalizeTtsPersonaId(raw.persona),
        personas: collectTtsPersonas(raw),
        summaryModel: normalizeOptionalString(raw.summaryModel),
        modelOverrides: resolveModelOverridePolicy(raw.modelOverrides),
        providerConfigs: collectDirectProviderConfigEntries(raw),
        prefsPath: raw.prefsPath,
        maxTextLength: raw.maxTextLength ?? DEFAULT_MAX_TEXT_LENGTH,
        timeoutMs,
        timeoutMsSource,
        rawConfig: raw,
        sourceConfig: cfg,
    };
}
export function resolveTtsPrefsPath(config) {
    return resolveTtsPrefsPathValue(config.prefsPath);
}
export function readTtsPrefs(prefsPath) {
    try {
        if (!existsSync(prefsPath)) {
            return {};
        }
        const parsed = JSON.parse(readFileSync(prefsPath, "utf8"));
        return asNonArrayRecord(parsed);
    }
    catch {
        return {};
    }
}
function resolveTtsAutoModeFromPrefs(prefs) {
    const auto = normalizeTtsAutoMode(prefs.tts?.auto);
    if (auto) {
        return auto;
    }
    if (typeof prefs.tts?.enabled === "boolean") {
        return prefs.tts.enabled ? "always" : "off";
    }
    return undefined;
}
export function resolveTtsAutoMode(params) {
    const sessionAuto = normalizeTtsAutoMode(params.sessionAuto);
    if (sessionAuto) {
        return sessionAuto;
    }
    return resolveTtsAutoModeFromPrefs(readTtsPrefs(params.prefsPath)) ?? params.config.auto;
}
function resolveTtsPersonaIdFromPrefs(config, prefs) {
    if (prefs.tts && Object.hasOwn(prefs.tts, "persona")) {
        return normalizeTtsPersonaId(prefs.tts.persona);
    }
    return normalizeTtsPersonaId(config.persona);
}
export function resolveTtsPersonaFromPrefs(config, prefs) {
    const personaId = resolveTtsPersonaIdFromPrefs(config, prefs);
    return personaId ? config.personas[personaId] : undefined;
}
export function resolveTtsSettingsSnapshot(params) {
    const config = resolveTtsConfig(params.cfg, {
        agentId: params.agentId,
        channelId: params.channelId,
        accountId: params.accountId,
    });
    const prefsPath = resolveTtsPrefsPath(config);
    const prefs = readTtsPrefs(prefsPath);
    const personaId = resolveTtsPersonaIdFromPrefs(config, prefs);
    const persona = personaId ? config.personas[personaId] : undefined;
    const prefsProvider = normalizeConfiguredSpeechProviderId(prefs.tts?.provider);
    const personaProvider = normalizeConfiguredSpeechProviderId(persona?.provider);
    const configuredProvider = config.providerSource === "config"
        ? (normalizeConfiguredSpeechProviderId(config.provider) ?? config.provider)
        : undefined;
    const providerPreference = prefsProvider
        ? { provider: prefsProvider, source: "prefs" }
        : personaProvider
            ? { provider: personaProvider, source: "persona" }
            : configuredProvider
                ? { provider: configuredProvider, source: "config" }
                : undefined;
    return {
        autoMode: normalizeTtsAutoMode(params.sessionAuto) ?? resolveTtsAutoModeFromPrefs(prefs) ?? config.auto,
        config,
        maxLength: prefs.tts?.maxLength ?? DEFAULT_TTS_MAX_LENGTH,
        ...(persona ? { persona } : {}),
        ...(personaId ? { personaId } : {}),
        ...(providerPreference
            ? { preferredProvider: providerPreference.provider, providerPreference }
            : {}),
        prefsPath,
        summarize: prefs.tts?.summarize ?? DEFAULT_TTS_SUMMARIZE,
    };
}
export function buildTtsSystemPromptHint(cfg, agentId, options) {
    const settings = resolveTtsSettingsSnapshot({ cfg, agentId });
    if (settings.autoMode === "off") {
        return undefined;
    }
    const structured = options?.messageToolOnly === true;
    const autoHint = settings.autoMode === "inbound"
        ? "Only use TTS when the user's last message includes audio/voice."
        : settings.autoMode === "tagged"
            ? structured
                ? "Use TTS only through message(action=send) speech fields."
                : "Only use TTS when you include [[tts:key=value]] directives or a [[tts:text]]...[[/tts:text]] block."
            : undefined;
    return [
        "Voice (TTS) is enabled.",
        autoHint,
        settings.persona
            ? `Active TTS persona: ${settings.persona.label ?? settings.persona.id}${settings.persona.description ? ` - ${settings.persona.description}` : ""}.`
            : undefined,
        `Keep spoken text ≤${settings.maxLength} chars to avoid auto-summary (summary ${settings.summarize ? "on" : "off"}).`,
        structured
            ? "If workspace context (especially MEMORY.md) tells you not to use TTS or to use a local voice workflow, follow that workspace instruction instead."
            : "If workspace context (especially MEMORY.md) tells you not to use [[tts:...]] or to use a local/non-tagged voice workflow, follow that workspace instruction instead.",
        structured
            ? "Use message(action=send) with voiceText and optional voiceProvider/voiceId."
            : "Use [[tts:...]] and optional [[tts:text]]...[[/tts:text]] to control voice/expressiveness.",
    ]
        .filter(Boolean)
        .join("\n");
}
export function isTtsEnabled(config, prefsPath, sessionAuto) {
    return resolveTtsAutoMode({ config, prefsPath, sessionAuto }) !== "off";
}
export function getTtsPersona(config, prefsPath) {
    return resolveTtsPersonaFromPrefs(config, readTtsPrefs(prefsPath));
}
export function listTtsPersonas(config) {
    return Object.values(config.personas).toSorted((left, right) => left.id.localeCompare(right.id));
}
export function getTtsMaxLength(prefsPath) {
    return readTtsPrefs(prefsPath).tts?.maxLength ?? DEFAULT_TTS_MAX_LENGTH;
}
export function isSummarizationEnabled(prefsPath) {
    return readTtsPrefs(prefsPath).tts?.summarize ?? DEFAULT_TTS_SUMMARIZE;
}
