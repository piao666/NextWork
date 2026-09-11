import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
export const DEFAULT_FAST_MODE_AUTO_ON_SECONDS = 60;
function modelConfigKey(provider, model) {
    const providerId = provider?.trim() ?? "";
    const modelId = model?.trim() ?? "";
    if (!providerId) {
        return modelId;
    }
    if (!modelId) {
        return providerId;
    }
    return normalizeLowercaseStringOrEmpty(modelId).startsWith(`${normalizeLowercaseStringOrEmpty(providerId)}/`)
        ? modelId
        : `${providerId}/${modelId}`;
}
export function resolveFastModeModelParams(params) {
    const models = params.cfg?.agents?.defaults?.models;
    if (!models) {
        return undefined;
    }
    return models[modelConfigKey(params.provider, params.model)]?.params;
}
function normalizeFastModeAutoOnSeconds(value) {
    return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}
export function resolveFastModeModelAutoOnSeconds(params) {
    const modelParams = resolveFastModeModelParams(params);
    return (normalizeFastModeAutoOnSeconds(modelParams?.fastAutoOnSeconds) ??
        normalizeFastModeAutoOnSeconds(modelParams?.fast_auto_on_seconds) ??
        normalizeFastModeAutoOnSeconds(modelParams?.fastSeconds) ??
        normalizeFastModeAutoOnSeconds(modelParams?.fast_seconds) ??
        DEFAULT_FAST_MODE_AUTO_ON_SECONDS);
}
export function resolveFastModeForElapsed(params) {
    const nowMs = params.nowMs ?? Date.now();
    const elapsedMs = Math.max(0, nowMs - params.startedAtMs);
    const fastAutoOnSeconds = normalizeFastModeAutoOnSeconds(params.fastAutoOnSeconds) ?? DEFAULT_FAST_MODE_AUTO_ON_SECONDS;
    const thresholdMs = fastAutoOnSeconds * 1000;
    const enabled = params.mode === "auto" ? elapsedMs <= thresholdMs : params.mode === true;
    const elapsedSeconds = Math.floor(elapsedMs / 1000);
    return {
        mode: params.mode,
        enabled,
        elapsedSeconds,
        fastAutoOnSeconds,
    };
}
export function formatFastModeAutoProgressText(params) {
    if (params.enabled) {
        return "💨Fast: auto-on";
    }
    const fastAutoOnSeconds = normalizeFastModeAutoOnSeconds(params.fastAutoOnSeconds) ?? DEFAULT_FAST_MODE_AUTO_ON_SECONDS;
    return `💨Fast: auto-off(${params.elapsedSeconds}s>=${fastAutoOnSeconds}s)`;
}
export function formatFastModeValue(mode) {
    return mode === "auto" ? "auto" : mode === true ? "on" : "off";
}
export function formatFastModeAutoLabel(params) {
    const fastAutoOnSeconds = normalizeFastModeAutoOnSeconds(params?.fastAutoOnSeconds) ?? DEFAULT_FAST_MODE_AUTO_ON_SECONDS;
    return `auto (${fastAutoOnSeconds} sec)`;
}
export function formatFastModeStatusValue(params) {
    if (params.mode === "auto") {
        return formatFastModeAutoLabel({ fastAutoOnSeconds: params.fastAutoOnSeconds });
    }
    return formatFastModeValue(params.mode);
}
export function formatFastModeCommandOptions(params) {
    return `on, off, ${formatFastModeAutoLabel({
        fastAutoOnSeconds: params?.fastAutoOnSeconds,
    })}, default, status`;
}
export function formatFastModeSourceSuffix(source) {
    switch (source) {
        case "session":
            return " (session)";
        case "agent":
            return " (default: agent)";
        case "config":
            return " (default: model)";
        case "default":
            return " (default)";
        default:
            return "";
    }
}
export function formatFastModeCurrentStatus(params) {
    const label = params.label ?? "Current fast mode";
    return `${label}: ${formatFastModeStatusValue({
        mode: params.mode,
        fastAutoOnSeconds: params.fastAutoOnSeconds,
    })}${formatFastModeSourceSuffix(params.source)}.`;
}
