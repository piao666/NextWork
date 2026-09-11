// Thread-binding policy resolution for channel/account session spawning.
import { asNonNegativeFiniteNumber, MAX_DATE_TIMESTAMP_MS, } from "@openclaw/normalization-core/number-coercion";
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { normalizeAccountId } from "../routing/session-key.js";
import { resolveThreadBindingLifecycle as resolveSharedThreadBindingLifecycle, } from "../shared/thread-binding-lifecycle.js";
import { asBoolean } from "../utils/boolean.js";
import { getLoadedChannelPlugin } from "./plugins/index.js";
import { resolveBundledChannelThreadBindingDefaultPlacement } from "./plugins/thread-binding-api.js";
export { resolveThreadBindingLifecycle } from "../shared/thread-binding-lifecycle.js";
const DEFAULT_THREAD_BINDING_IDLE_HOURS = 24;
const DEFAULT_THREAD_BINDING_MAX_AGE_HOURS = 0;
function normalizeChannelId(value) {
    return normalizeLowercaseStringOrEmpty(value);
}
/** Returns true when top-level commands should spawn in a child thread by default. */
export function supportsAutomaticThreadBindingSpawn(channel) {
    return resolveDefaultTopLevelPlacement(channel) === "child";
}
/** Returns true when /thread here needs a native channel thread to exist first. */
export function requiresNativeThreadContextForThreadHere(channel) {
    return resolveDefaultTopLevelPlacement(channel) === "child";
}
/** Resolves whether a thread binding should attach to the current thread or create a child. */
export function resolveThreadBindingPlacementForCurrentContext(params) {
    if (resolveDefaultTopLevelPlacement(params.channel) !== "child") {
        return "current";
    }
    return params.threadId ? "current" : "child";
}
function resolveDefaultTopLevelPlacement(channel) {
    const normalized = normalizeChannelId(channel);
    if (!normalized) {
        return "current";
    }
    return (
    // Loaded plugin metadata wins; bundled metadata is the startup-safe fallback.
    getLoadedChannelPlugin(normalized)?.conversationBindings?.defaultTopLevelPlacement ??
        resolveBundledChannelThreadBindingDefaultPlacement(normalized) ??
        "current");
}
function normalizeThreadBindingHours(raw) {
    return asNonNegativeFiniteNumber(raw);
}
function resolveThreadBindingHoursMs(raw, fallbackHours) {
    const hours = normalizeThreadBindingHours(raw) ?? fallbackHours;
    const durationMs = Math.floor(hours * 60 * 60 * 1000);
    if (!Number.isFinite(durationMs) || durationMs < 0) {
        return 0;
    }
    return Math.min(durationMs, MAX_DATE_TIMESTAMP_MS);
}
/** Resolves thread-binding idle timeout with channel/account override before session default. */
export function resolveThreadBindingIdleTimeoutMs(params) {
    return resolveThreadBindingHoursMs(params.channelIdleHoursRaw, normalizeThreadBindingHours(params.sessionIdleHoursRaw) ?? DEFAULT_THREAD_BINDING_IDLE_HOURS);
}
/** Resolves thread-binding max age with channel/account override before session default. */
export function resolveThreadBindingMaxAgeMs(params) {
    return resolveThreadBindingHoursMs(params.channelMaxAgeHoursRaw, normalizeThreadBindingHours(params.sessionMaxAgeHoursRaw) ??
        DEFAULT_THREAD_BINDING_MAX_AGE_HOURS);
}
/** Computes the effective expiry timestamp for a thread-binding lifecycle record. */
export function resolveThreadBindingEffectiveExpiresAt(params) {
    return resolveSharedThreadBindingLifecycle(params).expiresAt;
}
/** Resolves the effective enabled flag for thread bindings. */
export function resolveThreadBindingsEnabled(params) {
    return asBoolean(params.channelEnabledRaw) ?? asBoolean(params.sessionEnabledRaw) ?? true;
}
function resolveChannelThreadBindings(params) {
    const channels = params.cfg.channels;
    const channelConfig = channels?.[params.channel];
    const accountConfig = channelConfig?.accounts?.[params.accountId];
    return {
        root: channelConfig?.threadBindings,
        account: accountConfig?.threadBindings,
    };
}
function normalizeSpawnContext(value) {
    return value === "isolated" || value === "fork" ? value : undefined;
}
/** Resolves effective spawn policy from account, channel, then global thread-binding config. */
export function resolveThreadBindingSpawnPolicy(params) {
    const channel = normalizeChannelId(params.channel);
    const accountId = normalizeAccountId(params.accountId);
    const { root, account } = resolveChannelThreadBindings({ cfg: params.cfg, channel, accountId });
    const enabled = asBoolean(account?.enabled) ??
        asBoolean(root?.enabled) ??
        asBoolean(params.cfg.session?.threadBindings?.enabled) ??
        true;
    const spawnEnabledRaw = asBoolean(account?.spawnSessions) ??
        asBoolean(root?.spawnSessions) ??
        asBoolean(params.cfg.session?.threadBindings?.spawnSessions);
    const spawnEnabled = spawnEnabledRaw ?? true;
    const defaultSpawnContext = normalizeSpawnContext(account?.defaultSpawnContext) ??
        normalizeSpawnContext(root?.defaultSpawnContext) ??
        normalizeSpawnContext(params.cfg.session?.threadBindings?.defaultSpawnContext) ??
        "fork";
    return {
        channel,
        accountId,
        enabled,
        spawnEnabled,
        defaultSpawnContext,
    };
}
/** Resolves idle timeout for a concrete channel/account config scope. */
export function resolveThreadBindingIdleTimeoutMsForChannel(params) {
    const { root, account } = resolveThreadBindingChannelScope(params);
    return resolveThreadBindingIdleTimeoutMs({
        channelIdleHoursRaw: account?.idleHours ?? root?.idleHours,
        sessionIdleHoursRaw: params.cfg.session?.threadBindings?.idleHours,
    });
}
/** Resolves max age for a concrete channel/account config scope. */
export function resolveThreadBindingMaxAgeMsForChannel(params) {
    const { root, account } = resolveThreadBindingChannelScope(params);
    return resolveThreadBindingMaxAgeMs({
        channelMaxAgeHoursRaw: account?.maxAgeHours ?? root?.maxAgeHours,
        sessionMaxAgeHoursRaw: params.cfg.session?.threadBindings?.maxAgeHours,
    });
}
function resolveThreadBindingChannelScope(params) {
    const channel = normalizeChannelId(params.channel);
    const accountId = normalizeAccountId(params.accountId);
    return resolveChannelThreadBindings({
        cfg: params.cfg,
        channel,
        accountId,
    });
}
/** Formats the user-facing error for disabled thread bindings. */
export function formatThreadBindingDisabledError(params) {
    return `Thread bindings are disabled for ${params.channel} (set channels.${params.channel}.threadBindings.enabled=true to override for this account, or session.threadBindings.enabled=true globally).`;
}
/** Formats the user-facing error for disabled thread-bound session spawning. */
export function formatThreadBindingSpawnDisabledError(params) {
    return `Thread-bound session spawns are disabled for ${params.channel} (set channels.${params.channel}.threadBindings.spawnSessions=true to enable).`;
}
