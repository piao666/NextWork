// Resolution helpers derive media-understanding timeouts, prompts, byte/char
// caps, scope decisions, model entries, and concurrency.
import { MAX_TIMER_TIMEOUT_MS, resolveTimerTimeoutMs, } from "@openclaw/normalization-core/number-coercion";
import { logVerbose, shouldLogVerbose } from "../globals.js";
import { runtimeMediaModelSecretOwnerId } from "../secrets/runtime-media-secret-owner.js";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_CHARS_BY_CAPABILITY, DEFAULT_MEDIA_CONCURRENCY, DEFAULT_PROMPT, } from "./defaults.constants.js";
import { resolveEffectiveMediaEntryCapabilities } from "./entry-capabilities.js";
import { normalizeMediaUnderstandingChatType, resolveMediaUnderstandingScope } from "./scope.js";
/** Default per-provider media-understanding runtime timeout in milliseconds. */
const DEFAULT_MEDIA_RUNTIME_TIMEOUT_MS = 30000;
const MIN_MEDIA_TIMEOUT_MS = 1000;
/** Converts configured timeout seconds into a timer-safe millisecond deadline. */
export function resolveTimeoutMs(seconds, fallbackSeconds) {
    const value = typeof seconds === "number" && Number.isFinite(seconds) ? seconds : fallbackSeconds;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        return MIN_MEDIA_TIMEOUT_MS;
    }
    const timeoutMs = Math.floor(value * 1000);
    return resolveTimerTimeoutMs(Number.isFinite(timeoutMs) ? timeoutMs : MAX_TIMER_TIMEOUT_MS, MIN_MEDIA_TIMEOUT_MS, MIN_MEDIA_TIMEOUT_MS);
}
/** Clamps an already-millisecond runtime timeout to the shared timer bounds. */
export function resolveMediaRuntimeTimeoutMs(timeoutMs) {
    return resolveTimerTimeoutMs(timeoutMs, DEFAULT_MEDIA_RUNTIME_TIMEOUT_MS);
}
/** Resolves the provider prompt and appends length guidance for non-audio outputs. */
export function resolvePrompt(capability, prompt, maxChars) {
    const base = prompt?.trim() || DEFAULT_PROMPT[capability];
    if (!maxChars || capability === "audio") {
        return base;
    }
    return `${base} Respond in at most ${maxChars} characters.`;
}
/** Resolves the effective max response characters for a model entry and capability. */
export function resolveMaxChars(params) {
    const { capability, entry, cfg } = params;
    const configured = entry.maxChars ?? params.config?.maxChars ?? cfg.tools?.media?.[capability]?.maxChars;
    if (typeof configured === "number") {
        return configured;
    }
    return DEFAULT_MAX_CHARS_BY_CAPABILITY[capability];
}
/** Resolves the effective input byte cap for a model entry and capability. */
export function resolveMaxBytes(params) {
    const configured = params.entry.maxBytes ??
        params.config?.maxBytes ??
        params.cfg.tools?.media?.[params.capability]?.maxBytes;
    if (typeof configured === "number") {
        return configured;
    }
    return DEFAULT_MAX_BYTES[params.capability];
}
/** Maps the message context to an allow/deny decision for configured media scope rules. */
export function resolveScopeDecision(params) {
    return resolveMediaUnderstandingScope({
        scope: params.scope,
        sessionKey: params.ctx.SessionKey,
        channel: params.ctx.Surface ?? params.ctx.Provider,
        chatType: normalizeMediaUnderstandingChatType(params.ctx.ChatType),
    });
}
/** Resolves configured model entries that can handle the requested media capability. */
export function resolveModelEntries(params) {
    const { cfg, capability, config } = params;
    const sharedModels = cfg.tools?.media?.models ?? [];
    const entries = sharedModels.map((entry, index) => ({
        entry,
        source: "shared",
        secretOwnerId: runtimeMediaModelSecretOwnerId({ source: "shared", index }),
    }));
    if (entries.length === 0) {
        return [];
    }
    return entries
        .filter(({ entry, source }) => {
        const caps = resolveEffectiveMediaEntryCapabilities({
            entry,
            source,
            providerRegistry: params.providerRegistry,
        });
        if (!caps || caps.length === 0) {
            if (source === "shared") {
                if (shouldLogVerbose()) {
                    logVerbose(`Skipping shared media model without capabilities: ${entry.provider ?? entry.command ?? "unknown"}`);
                }
                return false;
            }
            return true;
        }
        return caps.includes(capability);
    })
        .map(({ entry, secretOwnerId }) => ({ entry, secretOwnerId }))
        .toSorted((left, right) => {
        const preferred = config?.preferredModel?.trim();
        if (!preferred) {
            return 0;
        }
        return (preferredMediaModelRank(right.entry, preferred) -
            preferredMediaModelRank(left.entry, preferred));
    });
}
function preferredMediaModelRank(entry, preferred) {
    if (entry.type === "cli" || entry.command) {
        return preferred === `cli:${entry.command ?? ""}` ? 2 : 0;
    }
    const model = entry.model?.trim();
    if (!model) {
        return preferred === `provider:${entry.provider?.trim() ?? ""}` ? 2 : 0;
    }
    if (preferred === `${entry.provider?.trim() ?? ""}/${model}`) {
        return 2;
    }
    return preferred === model ? 1 : 0;
}
/** Resolves the bounded media-understanding task concurrency from config. */
export function resolveConcurrency(cfg) {
    const configured = cfg.tools?.media?.concurrency;
    if (typeof configured === "number" && Number.isFinite(configured) && configured > 0) {
        return Math.floor(configured);
    }
    return DEFAULT_MEDIA_CONCURRENCY;
}
