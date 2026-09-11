// TTS config helpers read and normalize text-to-speech provider settings.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { asOptionalRecord as asObjectRecord, isRecord as isPlainObject, } from "@openclaw/normalization-core/record-coerce";
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { resolveAgentConfig } from "../agents/agent-scope-config.js";
import { mergeDeep } from "../infra/deep-merge.js";
import { normalizeAccountId } from "../routing/session-key.js";
import { readConfigMachineState } from "../state/config-machine-state.js";
import { resolveConfigDir, resolveUserPath } from "../utils.js";
import { normalizeTtsAutoMode } from "./tts-auto-mode.js";
export { normalizeTtsAutoMode } from "./tts-auto-mode.js";
function resolveAgentTtsOverride(cfg, agentId) {
    if (!agentId) {
        return undefined;
    }
    return resolveAgentConfig(cfg, agentId)?.tts;
}
function resolveTtsConfigContext(contextOrAgentId) {
    return typeof contextOrAgentId === "string"
        ? { agentId: contextOrAgentId }
        : (contextOrAgentId ?? {});
}
function resolveRecordEntry(entries, id, normalize) {
    const normalizedId = normalizeOptionalString(id);
    if (!entries || !normalizedId) {
        return undefined;
    }
    if (Object.hasOwn(entries, normalizedId)) {
        return entries[normalizedId];
    }
    const normalized = normalize(normalizedId);
    const key = Object.keys(entries).find((candidate) => normalize(candidate) === normalized);
    return key ? entries[key] : undefined;
}
function asTtsConfig(value) {
    return isPlainObject(value) ? value : undefined;
}
function resolveChannelConfig(cfg, channelId) {
    if (!isPlainObject(cfg.channels)) {
        return undefined;
    }
    const normalizedChannelId = normalizeOptionalString(channelId);
    if (!normalizedChannelId) {
        return undefined;
    }
    return asObjectRecord(resolveRecordEntry(cfg.channels, normalizedChannelId, normalizeLowercaseStringOrEmpty));
}
function resolveChannelTtsOverride(cfg, context) {
    return asTtsConfig(resolveChannelConfig(cfg, context.channelId)?.tts);
}
function resolveAccountTtsOverride(cfg, context) {
    const channelConfig = resolveChannelConfig(cfg, context.channelId);
    const accounts = isPlainObject(channelConfig?.accounts) ? channelConfig.accounts : undefined;
    const accountConfig = resolveRecordEntry(accounts, context.accountId, normalizeAccountId);
    return asTtsConfig(asObjectRecord(accountConfig)?.tts);
}
/** Resolve effective TTS config after applying global, agent, channel, and account layers. */
export function resolveEffectiveTtsConfig(cfg, contextOrAgentId) {
    const context = resolveTtsConfigContext(contextOrAgentId);
    const base = cfg.tts ?? {};
    const agentOverride = resolveAgentTtsOverride(cfg, context.agentId);
    const channelOverride = resolveChannelTtsOverride(cfg, context);
    const accountOverride = resolveAccountTtsOverride(cfg, context);
    let merged = base;
    for (const override of [agentOverride, channelOverride, accountOverride]) {
        merged = mergeDeep(merged, override ?? {});
    }
    return merged;
}
/** Resolve the configured TTS mode, defaulting to final-answer synthesis. */
export function resolveConfiguredTtsMode(cfg, contextOrAgentId) {
    return resolveEffectiveTtsConfig(cfg, contextOrAgentId).mode ?? "final";
}
function resolveTtsPrefsPathValue(prefsPath, machinePrefsPath) {
    if (prefsPath?.trim()) {
        return resolveUserPath(prefsPath.trim());
    }
    const envPath = process.env.OPENCLAW_TTS_PREFS?.trim();
    if (envPath) {
        return resolveUserPath(envPath);
    }
    if (machinePrefsPath?.trim()) {
        return resolveUserPath(machinePrefsPath.trim());
    }
    return path.join(resolveConfigDir(process.env), "settings", "tts.json");
}
function readTtsPrefsAutoMode(prefsPath) {
    try {
        if (!existsSync(prefsPath)) {
            return undefined;
        }
        const prefs = JSON.parse(readFileSync(prefsPath, "utf8"));
        const auto = normalizeTtsAutoMode(prefs.tts?.auto);
        if (auto) {
            return auto;
        }
        if (typeof prefs.tts?.enabled === "boolean") {
            return prefs.tts.enabled ? "always" : "off";
        }
    }
    catch {
        return undefined;
    }
    return undefined;
}
/** Return whether this payload should attempt TTS based on session, prefs, and config. */
export function shouldAttemptTtsPayload(params) {
    const sessionAuto = normalizeTtsAutoMode(params.ttsAuto);
    if (sessionAuto) {
        return sessionAuto !== "off";
    }
    const raw = resolveEffectiveTtsConfig(params.cfg, params);
    const scopedPrefsPath = raw.prefsPath;
    const prefsAuto = readTtsPrefsAutoMode(resolveTtsPrefsPathValue(scopedPrefsPath, readConfigMachineState("tts.prefsPath")));
    if (prefsAuto) {
        return prefsAuto !== "off";
    }
    const configuredAuto = normalizeTtsAutoMode(raw?.auto);
    if (configuredAuto) {
        return configuredAuto !== "off";
    }
    return raw?.enabled === true;
}
/** Return whether TTS directive markup should be stripped from user-visible text. */
export function shouldCleanTtsDirectiveText(params) {
    if (!shouldAttemptTtsPayload(params)) {
        return false;
    }
    return resolveEffectiveTtsConfig(params.cfg, params).modelOverrides?.enabled !== false;
}
