/** Shared normalization for thinking, verbosity, tracing, reasoning, and usage directives. */
import { normalizeFastMode, normalizeLowercaseStringOrEmpty, normalizeOptionalLowercaseString, } from "../../packages/normalization-core/src/string-coerce.js";
export { normalizeFastMode };
/** Complete canonical level set accepted by user-facing thinking controls. */
const ALL_THINKING_LEVELS = [
    "off",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "adaptive",
    "max",
    "ultra",
];
export const THINKING_LEVELS_HELP = ALL_THINKING_LEVELS.join("|");
export const BASE_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high"];
export const THINKING_LEVEL_RANKS = {
    off: 0,
    minimal: 10,
    low: 20,
    medium: 30,
    high: 40,
    adaptive: 30,
    xhigh: 60,
    max: 70,
    ultra: 80,
};
/** Normalizes user-provided thinking level strings to the canonical enum. */
export function normalizeThinkLevel(raw) {
    const key = normalizeOptionalLowercaseString(raw);
    if (!key) {
        return undefined;
    }
    const collapsed = key.replace(/[\s_-]+/g, "");
    if (collapsed === "adaptive" || collapsed === "auto") {
        return "adaptive";
    }
    if (collapsed === "max") {
        return "max";
    }
    if (collapsed === "ultra") {
        return "ultra";
    }
    if (collapsed === "xhigh" || collapsed === "extrahigh") {
        return "xhigh";
    }
    // `none` is a documented provider-native spelling for disabled reasoning; store canonical off.
    if (["off", "none"].includes(key)) {
        return "off";
    }
    if (["on", "enable", "enabled"].includes(key)) {
        return "low";
    }
    if (["min", "minimal"].includes(key)) {
        return "minimal";
    }
    if (["low", "thinkhard", "think-hard", "think_hard"].includes(key)) {
        return "low";
    }
    if (["mid", "med", "medium", "thinkharder", "think-harder", "harder"].includes(key)) {
        return "medium";
    }
    if (["high", "ultrathink", "think-hard", "thinkhardest", "highest"].includes(key)) {
        return "high";
    }
    if (["think"].includes(key)) {
        return "minimal";
    }
    return undefined;
}
/** Returns true for command values that clear an inherited session override. */
export function isSessionDefaultDirectiveValue(raw) {
    const key = normalizeOptionalLowercaseString(raw);
    if (!key) {
        return false;
    }
    return ["default", "inherit", "inherited", "clear", "reset", "unpin"].includes(key);
}
/** Chooses the default thinking level for one provider/model catalog entry. */
export function resolveThinkingDefaultForModelCore(params) {
    const candidate = params.catalog?.find((entry) => entry.provider === params.provider && entry.id === params.model);
    return candidate?.reasoning ? "low" : "off";
}
function normalizeOnOffFullLevel(raw) {
    const key = normalizeOptionalLowercaseString(raw);
    if (!key) {
        return undefined;
    }
    if (["off", "false", "no", "0"].includes(key)) {
        return "off";
    }
    if (["full", "all", "everything"].includes(key)) {
        return "full";
    }
    if (["on", "minimal", "true", "yes", "1"].includes(key)) {
        return "on";
    }
    return undefined;
}
/** Normalizes /verbose values. */
export function normalizeVerboseLevel(raw) {
    return normalizeOnOffFullLevel(raw);
}
/** Normalizes /trace values. */
export function normalizeTraceLevel(raw) {
    const key = normalizeOptionalLowercaseString(raw);
    if (!key) {
        return undefined;
    }
    if (["off", "false", "no", "0"].includes(key)) {
        return "off";
    }
    if (["on", "true", "yes", "1"].includes(key)) {
        return "on";
    }
    if (["raw", "unfiltered"].includes(key)) {
        return "raw";
    }
    return undefined;
}
/** Normalizes response usage display values. */
export function normalizeUsageDisplay(raw) {
    if (!raw) {
        return undefined;
    }
    const key = normalizeLowercaseStringOrEmpty(raw);
    if (["off", "false", "no", "0", "disable", "disabled"].includes(key)) {
        return "off";
    }
    if (["on", "true", "yes", "1", "enable", "enabled"].includes(key)) {
        return "tokens";
    }
    if (["tokens", "token", "tok", "minimal", "min"].includes(key)) {
        return "tokens";
    }
    if (["full", "session"].includes(key)) {
        return "full";
    }
    return undefined;
}
/** Resolves response usage display mode with the persisted default. */
export function resolveResponseUsageMode(raw) {
    return normalizeUsageDisplay(raw) ?? "off";
}
function resolveMessagesResponseUsageDefault(configured, channel) {
    if (typeof configured === "string") {
        return configured;
    }
    if (configured && typeof configured === "object") {
        return (channel ? configured[channel] : undefined) ?? configured.default;
    }
    return undefined;
}
export function resolveEffectiveResponseUsage(sessionRaw, configured, channel) {
    const sessionNormalized = normalizeUsageDisplay(sessionRaw);
    if (sessionNormalized !== undefined) {
        return sessionNormalized;
    }
    const configDefault = resolveMessagesResponseUsageDefault(configured, channel);
    return resolveResponseUsageMode(configDefault);
}
/** Normalizes elevated execution policy values. */
export function normalizeElevatedLevel(raw) {
    if (!raw) {
        return undefined;
    }
    const key = normalizeLowercaseStringOrEmpty(raw);
    if (["off", "false", "no", "0"].includes(key)) {
        return "off";
    }
    if (["full", "auto", "auto-approve", "autoapprove"].includes(key)) {
        return "full";
    }
    if (["ask", "prompt", "approval", "approve"].includes(key)) {
        return "ask";
    }
    if (["on", "true", "yes", "1"].includes(key)) {
        return "on";
    }
    return undefined;
}
/** Normalizes reasoning visibility values. */
export function normalizeReasoningLevel(raw) {
    if (!raw) {
        return undefined;
    }
    const key = normalizeLowercaseStringOrEmpty(raw);
    if (["off", "false", "no", "0", "hide", "hidden", "disable", "disabled"].includes(key)) {
        return "off";
    }
    if (["on", "true", "yes", "1", "show", "visible", "enable", "enabled"].includes(key)) {
        return "on";
    }
    if (["stream", "streaming", "draft", "live"].includes(key)) {
        return "stream";
    }
    return undefined;
}
