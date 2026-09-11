// Gateway webhook helpers for external hook dispatch into agents and wake flows.
import { randomUUID } from "node:crypto";
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { listAgentIds } from "../agents/agent-scope-config.js";
import { listChannelPlugins } from "../channels/plugins/index.js";
import { tryResolveLegacyCompatibilityAgentId } from "../config/legacy.default-agent-owner.js";
import { resolvePersistedSessionStoreOwnerForKey, } from "../config/sessions/session-store-owner.js";
import { readJsonBodyWithLimit, requestBodyErrorToText } from "../infra/http-body.js";
import { normalizeAgentId, normalizeAgentIdStrict, parseAgentSessionKey, } from "../routing/session-key.js";
import { normalizeMessageChannel } from "../utils/message-channel-core.js";
import { commitHookTransformMappingReload, hasHookTemplateExpressions, normalizeHookMatchPath, resolveHookMappings, } from "./hooks-mapping.js";
import { resolveAllowedAgentIds } from "./hooks-policy.js";
const DEFAULT_HOOKS_PATH = "/hooks";
const DEFAULT_HOOKS_MAX_BODY_BYTES = 256 * 1024;
const MAX_HOOK_IDEMPOTENCY_KEY_LENGTH = 256;
/** Resolve and validate hook config, returning null when hooks are disabled. */
export function resolveHooksConfig(cfg) {
    if (cfg.hooks?.enabled !== true) {
        return null;
    }
    const token = normalizeOptionalString(cfg.hooks?.token);
    if (!token) {
        throw new Error("hooks.enabled requires hooks.token");
    }
    const rawPath = normalizeOptionalString(cfg.hooks?.path) || DEFAULT_HOOKS_PATH;
    const withSlash = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
    const trimmed = withSlash.length > 1 ? withSlash.replace(/\/+$/, "") : withSlash;
    if (trimmed === "/") {
        throw new Error("hooks.path may not be '/'");
    }
    const mappings = resolveHookMappings(cfg.hooks);
    const defaultAgentId = tryResolveLegacyCompatibilityAgentId(cfg);
    // Global hook runs write a literal shared row, whose durable owner must win
    // over ambient hook defaults after migration sidecar state is gone.
    const globalSessionStoreOwner = cfg.session?.scope === "global"
        ? resolvePersistedSessionStoreOwnerForKey(cfg, "global")
        : { kind: "none" };
    const knownAgentIds = resolveKnownAgentIds(cfg, defaultAgentId);
    const allowedAgentIds = resolveAllowedAgentIds(cfg.hooks?.allowedAgentIds);
    const defaultSessionKey = resolveSessionKey(cfg.hooks?.defaultSessionKey);
    const allowedSessionKeyPrefixes = resolveAllowedSessionKeyPrefixes(cfg.hooks?.allowedSessionKeyPrefixes);
    if (defaultSessionKey &&
        allowedSessionKeyPrefixes &&
        !isSessionKeyAllowedByPrefix(defaultSessionKey, allowedSessionKeyPrefixes)) {
        throw new Error("hooks.defaultSessionKey must match hooks.allowedSessionKeyPrefixes");
    }
    if (!defaultSessionKey &&
        allowedSessionKeyPrefixes &&
        !isSessionKeyAllowedByPrefix("hook:example", allowedSessionKeyPrefixes)) {
        throw new Error("hooks.allowedSessionKeyPrefixes must include 'hook:' when hooks.defaultSessionKey is unset");
    }
    if (hasEffectiveTemplatedHookSessionKeyMapping(mappings) && !allowedSessionKeyPrefixes) {
        throw new Error("hooks.allowedSessionKeyPrefixes is required when a hook mapping sessionKey uses templates, even if hooks.allowRequestSessionKey=true");
    }
    return {
        basePath: trimmed,
        token,
        maxBodyBytes: DEFAULT_HOOKS_MAX_BODY_BYTES,
        maxBodyBytesByPath: resolveHookBodyLimitsByPath(mappings),
        mappings,
        agentPolicy: {
            defaultAgentId,
            globalSessionStoreOwner,
            knownAgentIds,
            allowedAgentIds,
        },
        sessionPolicy: {
            defaultSessionKey,
            allowRequestSessionKey: cfg.hooks?.allowRequestSessionKey === true,
            allowedSessionKeyPrefixes,
        },
    };
}
export function commitHooksConfigReload() {
    commitHookTransformMappingReload();
}
function resolveHookBodyLimitsByPath(mappings) {
    const byPath = new Map();
    for (const mapping of mappings) {
        if (!mapping.matchPath || !mapping.maxBodyBytes) {
            continue;
        }
        const current = byPath.get(mapping.matchPath) ?? DEFAULT_HOOKS_MAX_BODY_BYTES;
        byPath.set(mapping.matchPath, Math.max(current, mapping.maxBodyBytes));
    }
    return byPath;
}
/** Resolve the body byte bound for one hook sub-path (mapping-derived, floored at the default). */
export function resolveHookPathBodyLimit(hooksConfig, subPath) {
    const normalized = normalizeHookMatchPath(subPath);
    if (!normalized) {
        return hooksConfig.maxBodyBytes;
    }
    return hooksConfig.maxBodyBytesByPath.get(normalized) ?? hooksConfig.maxBodyBytes;
}
function resolveKnownAgentIds(cfg, defaultAgentId) {
    const known = new Set(listAgentIds(cfg));
    if (defaultAgentId) {
        known.add(defaultAgentId);
    }
    return known;
}
function resolveSessionKey(raw) {
    return normalizeOptionalString(raw);
}
function normalizeSessionKeyPrefix(raw) {
    const value = normalizeLowercaseStringOrEmpty(raw);
    return value ? value : undefined;
}
function resolveAllowedSessionKeyPrefixes(raw) {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const set = new Set();
    for (const prefix of raw) {
        const normalized = normalizeSessionKeyPrefix(prefix);
        if (!normalized) {
            continue;
        }
        set.add(normalized);
    }
    return set.size > 0 ? Array.from(set) : undefined;
}
/** Check whether a hook session key satisfies the configured prefix allowlist. */
export function isSessionKeyAllowedByPrefix(sessionKey, prefixes) {
    const normalized = normalizeLowercaseStringOrEmpty(sessionKey);
    if (!normalized) {
        return false;
    }
    return prefixes.some((prefix) => normalized.startsWith(prefix));
}
/** Extract the hook bearer token from Authorization or x-openclaw-token headers. */
export function extractHookToken(req) {
    const auth = normalizeOptionalString(req.headers.authorization) ?? "";
    if (normalizeLowercaseStringOrEmpty(auth).startsWith("bearer ")) {
        const token = auth.slice(7).trim();
        if (token) {
            return token;
        }
    }
    const headerToken = normalizeOptionalString(req.headers["x-openclaw-token"]) ?? "";
    if (headerToken) {
        return headerToken;
    }
    return undefined;
}
/** Read and normalize a hook JSON request body with gateway-friendly error text. */
export async function readJsonBody(req, maxBytes) {
    const result = await readJsonBodyWithLimit(req, {
        maxBytes,
        emptyObjectOnEmpty: true,
        destroyOnLimit: false,
    });
    if (result.ok) {
        return result;
    }
    if (result.code === "PAYLOAD_TOO_LARGE") {
        return { ok: false, error: "payload too large" };
    }
    if (result.code === "REQUEST_BODY_TIMEOUT") {
        return { ok: false, error: "request body timeout" };
    }
    if (result.code === "CONNECTION_CLOSED") {
        return { ok: false, error: requestBodyErrorToText("CONNECTION_CLOSED") };
    }
    return { ok: false, error: result.error };
}
/** Normalize request headers into lowercase string values for hook template matching. */
export function normalizeHookHeaders(req) {
    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
        const normalizedKey = normalizeLowercaseStringOrEmpty(key);
        if (typeof value === "string") {
            headers[normalizedKey] = value;
        }
        else if (Array.isArray(value) && value.length > 0) {
            headers[normalizedKey] = value.join(", ");
        }
    }
    return headers;
}
function normalizeHookPayloadAgentId(raw) {
    if (raw === undefined) {
        return { ok: true, value: undefined };
    }
    const agentId = typeof raw === "string" ? normalizeOptionalString(raw) : undefined;
    return agentId
        ? { ok: true, value: agentId }
        : { ok: false, error: "agentId must be a non-empty string" };
}
/** Validate a hook wake payload. */
export function normalizeWakePayload(payload) {
    const normalizedText = normalizeOptionalString(payload.text) ?? "";
    if (!normalizedText) {
        return { ok: false, error: "text required" };
    }
    const mode = payload.mode === "next-heartbeat" ? "next-heartbeat" : "now";
    const agentId = normalizeHookPayloadAgentId(payload.agentId);
    if (!agentId.ok) {
        return agentId;
    }
    const sessionKey = normalizeOptionalString(payload.sessionKey);
    if (payload.sessionKey !== undefined && !sessionKey) {
        return { ok: false, error: "sessionKey must be a non-empty string" };
    }
    if (mode === "next-heartbeat" && sessionKey) {
        return { ok: false, error: "sessionKey requires mode=now" };
    }
    return {
        ok: true,
        value: {
            text: normalizedText,
            mode,
            ...(agentId.value ? { agentId: agentId.value } : {}),
            ...(sessionKey ? { sessionKey } : {}),
        },
    };
}
const listHookChannelValues = () => ["last", ...listChannelPlugins().map((plugin) => plugin.id)];
/** Channel values accepted by hook agent dispatch. */
const getHookChannelSet = () => new Set(listHookChannelValues());
/** Render the current hook channel validation error from registered channel plugins. */
export const getHookChannelError = () => `channel must be ${listHookChannelValues().join("|")}`;
/** Resolve a raw hook channel value, defaulting omitted values to `last`. */
export function resolveHookChannel(raw) {
    if (raw === undefined) {
        return "last";
    }
    if (typeof raw !== "string") {
        return null;
    }
    const normalized = normalizeMessageChannel(raw);
    if (!normalized || !getHookChannelSet().has(normalized)) {
        return null;
    }
    return normalized;
}
/** Resolve hook delivery opt-out; any value except false means deliver. */
export function resolveHookDeliver(raw) {
    return raw !== false;
}
/** Normalize webhook delivery intent before any isolated cron work is scheduled. */
function normalizeHookAgentDelivery(params) {
    const deliver = resolveHookDeliver(params.deliver);
    if (!deliver) {
        return {
            ok: true,
            value: {
                deliver,
                channel: "last",
                to: undefined,
                accountId: undefined,
                delivery: { mode: "none" },
            },
        };
    }
    const to = normalizeOptionalString(params.to);
    const accountId = normalizeOptionalString(params.accountId);
    const channel = resolveHookChannel(params.channel);
    if (!channel) {
        return { ok: false, error: getHookChannelError() };
    }
    const hasChannel = params.channel !== undefined;
    const hasTo = params.to !== undefined;
    const hasAccountId = params.accountId !== undefined;
    if (!hasChannel && !hasTo && !hasAccountId) {
        return {
            ok: true,
            value: {
                deliver,
                channel,
                to,
                accountId,
                delivery: { mode: "none" },
            },
        };
    }
    if (hasTo && !to) {
        return {
            ok: false,
            error: "to must be a non-empty string for hook delivery",
        };
    }
    if (hasAccountId && !accountId) {
        return {
            ok: false,
            error: "accountId must be a non-empty string for hook delivery",
        };
    }
    if (hasAccountId && (!hasChannel || !to)) {
        return {
            ok: false,
            error: "accountId requires channel and to for hook delivery",
        };
    }
    if (!hasChannel || !to) {
        return {
            ok: false,
            error: "channel and to must be set together for hook delivery",
        };
    }
    if (channel === "last") {
        return {
            ok: false,
            error: "channel must name a concrete channel for hook delivery",
        };
    }
    return {
        ok: true,
        value: {
            deliver,
            channel,
            to,
            accountId,
            delivery: {
                mode: "announce",
                channel,
                to,
                ...(accountId ? { accountId } : {}),
            },
        },
    };
}
function resolveOptionalHookIdempotencyKey(raw) {
    if (typeof raw !== "string") {
        return undefined;
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_HOOK_IDEMPOTENCY_KEY_LENGTH) {
        return undefined;
    }
    return trimmed;
}
/** Resolve the hook idempotency key from headers or payload within length limits. */
export function resolveHookIdempotencyKey(params) {
    return (resolveOptionalHookIdempotencyKey(params.headers?.["idempotency-key"]) ||
        resolveOptionalHookIdempotencyKey(params.headers?.["x-openclaw-idempotency-key"]) ||
        resolveOptionalHookIdempotencyKey(params.payload.idempotencyKey));
}
/** Resolve an optional config-mapped target to a known agent or the configured default. */
function resolveHookTargetAgentId(hooksConfig, agentId) {
    const raw = normalizeOptionalString(agentId);
    if (!raw) {
        return undefined;
    }
    const normalized = normalizeAgentId(raw);
    return hooksConfig.agentPolicy.knownAgentIds.has(normalized)
        ? normalized
        : hooksConfig.agentPolicy.defaultAgentId;
}
/** Resolve request or config-mapped agent selection against durable session ownership. */
export function resolveEffectiveHookTargetAgentId(hooksConfig, agentId, source) {
    const raw = normalizeOptionalString(agentId);
    let selectedAgentId = source === "mapping" ? resolveHookTargetAgentId(hooksConfig, agentId) : undefined;
    if (source === "request" && raw) {
        const normalized = normalizeAgentIdStrict(raw);
        if (!normalized.ok) {
            return {
                ok: false,
                code: "unknown-agent",
                agentId: raw,
                error: `unknown agentId "${raw}"`,
            };
        }
        if (hooksConfig.agentPolicy.knownAgentIds.has(normalized.value)) {
            selectedAgentId = normalized.value;
        }
        else {
            return {
                ok: false,
                code: "unknown-agent",
                agentId: normalized.value,
                error: `unknown agentId "${normalized.value}"`,
            };
        }
    }
    const resolvedAgentId = selectedAgentId ?? hooksConfig.agentPolicy.defaultAgentId;
    const persistedOwner = hooksConfig.agentPolicy.globalSessionStoreOwner;
    if (persistedOwner.kind === "retired") {
        return {
            ok: false,
            code: "owner-retired",
            ownerAgentId: persistedOwner.agentId,
            error: `global session-store owner "${persistedOwner.agentId}" is no longer configured; restore that agent or update agents.defaults.sessionStore.agentId`,
        };
    }
    if (persistedOwner.kind === "configured" &&
        resolvedAgentId &&
        resolvedAgentId !== persistedOwner.agentId) {
        return {
            ok: false,
            code: "owner-conflict",
            agentId: resolvedAgentId,
            ownerAgentId: persistedOwner.agentId,
            error: `agentId "${resolvedAgentId}" conflicts with global session-store owner "${persistedOwner.agentId}"; use agentId "${persistedOwner.agentId}" or update agents.defaults.sessionStore.agentId`,
        };
    }
    const effectiveAgentId = persistedOwner.kind === "configured" ? persistedOwner.agentId : resolvedAgentId;
    if (!effectiveAgentId) {
        return { ok: false, code: "agent-required", error: getHookAgentSelectionError() };
    }
    return {
        ok: true,
        ...(selectedAgentId ? { selectedAgentId } : {}),
        effectiveAgentId,
    };
}
/** Check the hook agent allowlist against the effective target agent. */
export function isHookAgentAllowed(hooksConfig, effectiveAgentId) {
    const allowed = hooksConfig.agentPolicy.allowedAgentIds;
    if (allowed === undefined) {
        return true;
    }
    return allowed.has(effectiveAgentId);
}
/** Error message for hook agent allowlist failures. */
export const getHookAgentPolicyError = () => "agentId is not allowed by hooks.allowedAgentIds";
const getHookAgentSelectionError = () => "agentId is required when multiple agents are configured";
const getHookSessionKeyRequestPolicyError = () => "sessionKey is disabled for externally supplied hook payload values; set hooks.allowRequestSessionKey=true to enable";
/** Error message for hook session-key prefix allowlist failures. */
export const getHookSessionKeyPrefixError = (prefixes) => `sessionKey must start with one of: ${prefixes.join(", ")}`;
/** Resolve the hook dispatch session key from request, mapping, default, or generated id. */
export function resolveHookSessionKey(params) {
    const requested = resolveSessionKey(params.sessionKey);
    if (requested) {
        if ((params.source === "request" || params.source === "mapping-templated") &&
            !params.hooksConfig.sessionPolicy.allowRequestSessionKey) {
            return { ok: false, error: getHookSessionKeyRequestPolicyError() };
        }
        const allowedPrefixes = params.hooksConfig.sessionPolicy.allowedSessionKeyPrefixes;
        if (allowedPrefixes && !isSessionKeyAllowedByPrefix(requested, allowedPrefixes)) {
            return { ok: false, error: getHookSessionKeyPrefixError(allowedPrefixes) };
        }
        return { ok: true, value: requested };
    }
    const defaultSessionKey = params.hooksConfig.sessionPolicy.defaultSessionKey;
    if (defaultSessionKey) {
        return { ok: true, value: defaultSessionKey };
    }
    const generated = `hook:${(params.idFactory ?? randomUUID)()}`;
    const allowedPrefixes = params.hooksConfig.sessionPolicy.allowedSessionKeyPrefixes;
    if (allowedPrefixes && !isSessionKeyAllowedByPrefix(generated, allowedPrefixes)) {
        return { ok: false, error: getHookSessionKeyPrefixError(allowedPrefixes) };
    }
    return { ok: true, value: generated };
}
function hasTemplatedHookSessionKey(sessionKey) {
    return typeof sessionKey === "string" && hasHookTemplateExpressions(sessionKey);
}
function hasEffectiveTemplatedHookSessionKeyMapping(mappings) {
    const effectiveMappings = [];
    for (const mapping of mappings) {
        if (isHookMappingShadowed(mapping, effectiveMappings)) {
            continue;
        }
        effectiveMappings.push(mapping);
        if (hasTemplatedHookSessionKey(mapping.sessionKey)) {
            return true;
        }
    }
    return false;
}
function isHookMappingShadowed(mapping, earlierMappings) {
    return earlierMappings.some((earlier) => {
        if (earlier.matchPath && earlier.matchPath !== mapping.matchPath) {
            return false;
        }
        return !earlier.matchSource || earlier.matchSource === mapping.matchSource;
    });
}
/** Re-scope agent-prefixed hook session keys to the selected target agent. */
export function normalizeHookDispatchSessionKey(params) {
    const trimmed = normalizeOptionalString(params.sessionKey) ?? "";
    if (!trimmed || !params.targetAgentId) {
        return trimmed;
    }
    const parsed = parseAgentSessionKey(trimmed);
    if (!parsed) {
        return trimmed;
    }
    const targetAgentId = normalizeAgentId(params.targetAgentId);
    return `agent:${targetAgentId}:${parsed.rest}`;
}
/** Validate and normalize a hook agent payload before policy/session resolution. */
export function normalizeAgentPayload(payload) {
    const message = normalizeOptionalString(payload.message) ?? "";
    if (!message) {
        return { ok: false, error: "message required" };
    }
    const nameRaw = payload.name;
    const name = normalizeOptionalString(nameRaw) ?? "Hook";
    const agentId = normalizeHookPayloadAgentId(payload.agentId);
    if (!agentId.ok) {
        return agentId;
    }
    const idempotencyKey = resolveOptionalHookIdempotencyKey(payload.idempotencyKey);
    const wakeMode = payload.wakeMode === "next-heartbeat" ? "next-heartbeat" : "now";
    const sessionKeyRaw = payload.sessionKey;
    const sessionKey = normalizeOptionalString(sessionKeyRaw);
    const sessionModeRaw = payload.sessionMode;
    if (sessionModeRaw !== undefined &&
        sessionModeRaw !== "isolated" &&
        sessionModeRaw !== "persistent") {
        return { ok: false, error: "sessionMode must be isolated or persistent" };
    }
    const sessionMode = sessionModeRaw ?? "isolated";
    const delivery = normalizeHookAgentDelivery({
        deliver: payload.deliver,
        channel: payload.channel,
        to: payload.to,
        accountId: payload.accountId,
    });
    if (!delivery.ok) {
        return delivery;
    }
    const modelRaw = payload.model;
    const model = normalizeOptionalString(modelRaw);
    if (modelRaw !== undefined && !model) {
        return { ok: false, error: "model required" };
    }
    const thinkingRaw = payload.thinking;
    const thinking = normalizeOptionalString(thinkingRaw);
    const timeoutRaw = payload.timeoutSeconds;
    const timeoutSeconds = typeof timeoutRaw === "number" && Number.isFinite(timeoutRaw) && timeoutRaw > 0
        ? Math.floor(timeoutRaw)
        : undefined;
    return {
        ok: true,
        value: {
            message,
            name,
            agentId: agentId.value,
            idempotencyKey,
            wakeMode,
            sessionKey,
            sessionMode,
            ...delivery.value,
            model,
            thinking,
            timeoutSeconds,
        },
    };
}
