/**
 * Prepares Google prompt-cache payloads for embedded-agent stream calls.
 */
import crypto from "node:crypto";
import { sortPromptCacheToolsByName, stripSystemPromptCacheBoundary, } from "@openclaw/ai/internal/shared";
import { mergeTransportHeaders, sanitizeTransportPayloadText } from "@openclaw/ai/transports";
import { stableStringify } from "@openclaw/normalization-core";
import { asDateTimestampMs, isFutureDateTimestampMs, parseDateStringTimestampMs, resolveExpiresAtMsFromDurationMs, } from "@openclaw/normalization-core/number-coercion";
import { SessionTranscriptWriterClaimReboundError } from "../../config/sessions/transcript-write-context.js";
import { parseGeminiAuth } from "../../infra/gemini-auth.js";
import { normalizeGoogleApiBaseUrl } from "../../infra/google-api-base-url.js";
import { cancelUnreadResponseBody } from "../../infra/http-body.js";
import { streamWithPayloadPatch } from "../../llm/providers/stream-wrappers/stream-payload-utils.js";
import { isSecretValueRegisteredForRedaction } from "../../logging/secret-redaction-registry.js";
import { looksLikeSecretSentinel, mintSecretSentinel, resolveSecretSentinel, } from "../../secrets/sentinel.js";
import { readProviderJsonObjectResponse } from "../provider-http-errors.js";
import { resolveProviderRequestHeaders } from "../provider-request-config.js";
import { buildGuardedModelFetch } from "../provider-transport-fetch.js";
import { log } from "./logger.js";
import { isGooglePromptCacheEligible, resolveCacheRetention } from "./prompt-cache-retention.js";
const GOOGLE_PROMPT_CACHE_CUSTOM_TYPE = "openclaw.google-prompt-cache";
// CachedContent metadata responses are tiny (name + expireTime); cap the read so
// a buggy/hostile Google endpoint cannot stream an unbounded body into memory.
const GOOGLE_PROMPT_CACHE_RESPONSE_MAX_BYTES = 1024 * 1024;
const GOOGLE_PROMPT_CACHE_RETRY_BACKOFF_MS = 10 * 60000;
const GOOGLE_PROMPT_CACHE_SHORT_REFRESH_WINDOW_MS = 30000;
const GOOGLE_PROMPT_CACHE_LONG_REFRESH_WINDOW_MS = 5 * 60000;
function resolveGooglePromptCacheTtl(cacheRetention) {
    return cacheRetention === "long" ? "3600s" : "300s";
}
function resolveGooglePromptCacheRefreshWindowMs(cacheRetention) {
    return cacheRetention === "long"
        ? GOOGLE_PROMPT_CACHE_LONG_REFRESH_WINDOW_MS
        : GOOGLE_PROMPT_CACHE_SHORT_REFRESH_WINDOW_MS;
}
function digestSystemPrompt(systemPrompt) {
    return crypto.createHash("sha256").update(systemPrompt).digest("hex");
}
function resolveManagedSystemPrompt(systemPrompt) {
    const stripped = typeof systemPrompt === "string" ? stripSystemPromptCacheBoundary(systemPrompt) : "";
    const sanitized = sanitizeTransportPayloadText(stripped);
    return sanitized.trim() ? sanitized : undefined;
}
function resolveExplicitCachedContent(extraParams) {
    const raw = typeof extraParams?.cachedContent === "string"
        ? extraParams.cachedContent
        : typeof extraParams?.cached_content === "string"
            ? extraParams.cached_content
            : undefined;
    const trimmed = raw?.trim();
    return trimmed ? trimmed : undefined;
}
function buildGooglePromptCacheMatchKey(params) {
    return stableStringify(params);
}
function stringifyGooglePromptCacheKeyPart(value) {
    if (typeof value === "string") {
        return value;
    }
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
        return String(value);
    }
    return "";
}
function readLatestGooglePromptCacheEntry(sessionManager, matchKey) {
    try {
        const entries = sessionManager.getEntries();
        for (let i = entries.length - 1; i >= 0; i -= 1) {
            const entry = entries[i];
            if (entry?.type !== "custom" || entry?.customType !== GOOGLE_PROMPT_CACHE_CUSTOM_TYPE) {
                continue;
            }
            const data = entry.data;
            if (!data || typeof data !== "object") {
                continue;
            }
            const cacheData = data;
            const candidateKey = buildGooglePromptCacheMatchKey({
                provider: stringifyGooglePromptCacheKeyPart(cacheData.provider),
                modelId: stringifyGooglePromptCacheKeyPart(cacheData.modelId),
                modelApi: typeof cacheData.modelApi === "string" || cacheData.modelApi == null
                    ? cacheData.modelApi
                    : null,
                baseUrl: stringifyGooglePromptCacheKeyPart(cacheData.baseUrl),
                systemPromptDigest: stringifyGooglePromptCacheKeyPart(cacheData.systemPromptDigest),
                cacheConfigDigest: typeof cacheData.cacheConfigDigest === "string" ? cacheData.cacheConfigDigest : undefined,
            });
            if (candidateKey === matchKey) {
                return data;
            }
        }
    }
    catch {
        return null;
    }
    return null;
}
async function appendGooglePromptCacheEntry(sessionManager, entry) {
    try {
        await sessionManager.appendCustomEntry(GOOGLE_PROMPT_CACHE_CUSTOM_TYPE, entry);
    }
    catch (err) {
        if (err instanceof SessionTranscriptWriterClaimReboundError) {
            throw err;
        }
        // ignore persistence failures
    }
}
function readFutureExpireTime(value, now) {
    const timestamp = parseDateStringTimestampMs(value);
    return typeof value === "string" && isFutureDateTimestampMs(timestamp, { nowMs: now })
        ? { value, timestamp }
        : null;
}
function readGooglePromptCacheName(value) {
    if (typeof value !== "string" || !value.startsWith("cachedContents/")) {
        return null;
    }
    const id = value.slice("cachedContents/".length);
    if (!id || id === "." || id === "..") {
        return null;
    }
    try {
        return encodeURIComponent(id) === id ? value : null;
    }
    catch {
        return null;
    }
}
function convertManagedGoogleTools(tools) {
    if (tools.length === 0) {
        return undefined;
    }
    return [
        {
            functionDeclarations: sortPromptCacheToolsByName(tools).map((tool) => ({
                name: tool.name,
                description: tool.description,
                parametersJsonSchema: tool.parameters,
            })),
        },
    ];
}
function mapManagedGoogleToolChoice(choice) {
    if (!choice) {
        return undefined;
    }
    if (typeof choice === "object" &&
        choice !== null &&
        choice.type === "function") {
        const functionName = choice.function?.name;
        return typeof functionName === "string"
            ? { mode: "ANY", allowedFunctionNames: [functionName] }
            : { mode: "ANY" };
    }
    switch (choice) {
        case "none":
            return { mode: "NONE" };
        case "any":
        case "required":
            return { mode: "ANY" };
        default:
            return { mode: "AUTO" };
    }
}
function buildManagedGooglePromptCacheConfig(context, options) {
    const tools = context.tools?.length ? convertManagedGoogleTools(context.tools) : undefined;
    const toolChoice = tools
        ? mapManagedGoogleToolChoice(options?.toolChoice)
        : undefined;
    const toolConfig = toolChoice ? { functionCallingConfig: toolChoice } : undefined;
    const cacheConfigDigest = tools || toolConfig
        ? stableStringify({
            tools,
            toolConfig,
        })
        : undefined;
    return {
        cacheConfigDigest,
        tools,
        toolConfig,
    };
}
function buildManagedContextForCachedContent(context) {
    if (!context.systemPrompt && !context.tools?.length) {
        return context;
    }
    return {
        ...context,
        systemPrompt: undefined,
        tools: undefined,
    };
}
function resolveGooglePromptCacheAuthHeaders(params) {
    if (!looksLikeSecretSentinel(params.apiKey)) {
        const headers = parseGeminiAuth(params.apiKey).headers;
        if (!isSecretValueRegisteredForRedaction(params.apiKey)) {
            return headers;
        }
        return Object.fromEntries(Object.entries(headers).map(([name, value]) => [
            name,
            name.toLowerCase() === "authorization" || name.toLowerCase() === "x-goog-api-key"
                ? mintSecretSentinel(value, { label: `model-auth:${params.provider}` })
                : value,
        ]));
    }
    const resolved = resolveSecretSentinel(params.apiKey);
    if (resolved === undefined) {
        throw new Error(`Secret sentinel ${params.apiKey} is not registered in this process; refusing Google prompt-cache auth`);
    }
    return Object.fromEntries(Object.entries(parseGeminiAuth(resolved).headers).map(([name, value]) => {
        const isCredentialHeader = name.toLowerCase() === "authorization" || name.toLowerCase() === "x-goog-api-key";
        return [
            name,
            isCredentialHeader
                ? mintSecretSentinel(value, { label: `model-auth:${params.provider}` })
                : value,
        ];
    }));
}
function buildGooglePromptCacheHeaders(params) {
    const authHeaders = resolveGooglePromptCacheAuthHeaders({
        apiKey: params.apiKey,
        provider: params.model.provider,
    });
    return (resolveProviderRequestHeaders({
        provider: params.model.provider,
        api: params.model.api,
        baseUrl: params.baseUrl,
        capability: "llm",
        transport: "http",
        defaultHeaders: authHeaders,
        callerHeaders: params.headers,
        precedence: "caller-wins",
    }) ?? mergeTransportHeaders(authHeaders, params.headers));
}
async function requestGooglePromptCache(params) {
    const refreshing = "cachedContent" in params;
    const url = refreshing
        ? `${params.baseUrl}/${params.cachedContent}?updateMask=ttl`
        : `${params.baseUrl}/cachedContents`;
    const headers = buildGooglePromptCacheHeaders(params);
    const body = JSON.stringify(refreshing
        ? { ttl: resolveGooglePromptCacheTtl(params.cacheRetention) }
        : {
            model: params.modelId.startsWith("models/") ? params.modelId : `models/${params.modelId}`,
            ttl: resolveGooglePromptCacheTtl(params.cacheRetention),
            systemInstruction: { parts: [{ text: params.systemPrompt }] },
            ...(params.tools ? { tools: params.tools } : {}),
            ...(params.toolConfig ? { toolConfig: params.toolConfig } : {}),
        });
    let response;
    try {
        response = await params.fetchImpl(url, {
            method: refreshing ? "PATCH" : "POST",
            headers,
            body,
            signal: params.signal,
        });
        if (!response.ok) {
            throw new Error(`Google prompt cache request failed (${response.status})`);
        }
        const payload = await readProviderJsonObjectResponse(response, "Google prompt cache", {
            maxBytes: GOOGLE_PROMPT_CACHE_RESPONSE_MAX_BYTES,
            onOverflow: ({ size, maxBytes }) => new Error(`Google prompt cache response too large: ${size} bytes (limit: ${maxBytes} bytes)`),
            requestHeaders: headers,
        });
        const expiry = readFutureExpireTime(payload.expireTime, params.now);
        const cachedContent = refreshing
            ? params.cachedContent
            : readGooglePromptCacheName(payload.name);
        if (!cachedContent || !expiry) {
            throw new Error("Google prompt cache response is invalid");
        }
        return { cachedContent, expireTime: expiry.value };
    }
    catch {
        params.signal?.throwIfAborted();
        return null;
    }
    finally {
        await cancelUnreadResponseBody(response);
    }
}
async function ensureGooglePromptCache(params, deps) {
    const baseUrl = normalizeGoogleApiBaseUrl(params.model.baseUrl);
    const now = asDateTimestampMs(deps.now?.() ?? Date.now());
    if (now === undefined) {
        return null;
    }
    const systemPromptDigest = digestSystemPrompt(params.systemPrompt);
    const matchKey = buildGooglePromptCacheMatchKey({
        provider: params.provider,
        modelId: params.model.id,
        modelApi: params.model.api,
        baseUrl,
        systemPromptDigest,
        cacheConfigDigest: params.cacheConfigDigest,
    });
    const latestEntry = readLatestGooglePromptCacheEntry(params.sessionManager, matchKey);
    if (latestEntry?.status === "failed" &&
        isFutureDateTimestampMs(latestEntry.retryAfter, { nowMs: now })) {
        return null;
    }
    const fetchImpl = (deps.buildGuardedFetch ?? buildGuardedModelFetch)(params.model);
    const refreshWindowMs = resolveGooglePromptCacheRefreshWindowMs(params.cacheRetention);
    const cachedContent = latestEntry?.status === "ready" ? readGooglePromptCacheName(latestEntry.cachedContent) : null;
    if (latestEntry?.status === "ready" && cachedContent) {
        const expiry = readFutureExpireTime(latestEntry.expireTime, now);
        if (expiry) {
            const needsRefresh = expiry.timestamp - now <= refreshWindowMs;
            if (!needsRefresh) {
                return cachedContent;
            }
            const refreshed = await requestGooglePromptCache({
                apiKey: params.apiKey,
                baseUrl,
                cacheRetention: params.cacheRetention,
                cachedContent,
                fetchImpl,
                headers: params.model.headers,
                model: params.model,
                now,
                signal: params.signal,
            });
            if (refreshed) {
                await appendGooglePromptCacheEntry(params.sessionManager, {
                    status: "ready",
                    timestamp: now,
                    provider: params.provider,
                    modelId: params.model.id,
                    modelApi: params.model.api,
                    baseUrl,
                    systemPromptDigest,
                    cacheConfigDigest: params.cacheConfigDigest,
                    cacheRetention: params.cacheRetention,
                    cachedContent,
                    expireTime: refreshed.expireTime,
                });
                return cachedContent;
            }
            return cachedContent;
        }
    }
    const created = await requestGooglePromptCache({
        apiKey: params.apiKey,
        baseUrl,
        cacheRetention: params.cacheRetention,
        fetchImpl,
        headers: params.model.headers,
        model: params.model,
        modelId: params.model.id,
        now,
        signal: params.signal,
        systemPrompt: params.systemPrompt,
        tools: params.tools,
        toolConfig: params.toolConfig,
    });
    if (!created) {
        await appendGooglePromptCacheEntry(params.sessionManager, {
            status: "failed",
            timestamp: now,
            provider: params.provider,
            modelId: params.model.id,
            modelApi: params.model.api,
            baseUrl,
            systemPromptDigest,
            cacheConfigDigest: params.cacheConfigDigest,
            cacheRetention: params.cacheRetention,
            retryAfter: resolveExpiresAtMsFromDurationMs(GOOGLE_PROMPT_CACHE_RETRY_BACKOFF_MS, { nowMs: now }) ?? 0,
        });
        return null;
    }
    await appendGooglePromptCacheEntry(params.sessionManager, {
        status: "ready",
        timestamp: now,
        provider: params.provider,
        modelId: params.model.id,
        modelApi: params.model.api,
        baseUrl,
        systemPromptDigest,
        cacheConfigDigest: params.cacheConfigDigest,
        cacheRetention: params.cacheRetention,
        cachedContent: created.cachedContent,
        expireTime: created.expireTime,
    });
    return created.cachedContent;
}
export async function prepareGooglePromptCacheStreamFn(params, deps = {}) {
    if (!params.streamFn) {
        return undefined;
    }
    if (resolveExplicitCachedContent(params.extraParams)) {
        return undefined;
    }
    if (!isGooglePromptCacheEligible({ modelApi: params.model.api, modelId: params.modelId })) {
        return undefined;
    }
    const resolvedRetention = resolveCacheRetention(params.extraParams, params.provider, params.model.api, params.modelId);
    if (resolvedRetention !== "short" && resolvedRetention !== "long") {
        return undefined;
    }
    const systemPrompt = resolveManagedSystemPrompt(params.systemPrompt);
    const apiKey = params.apiKey?.trim();
    if (!systemPrompt || !apiKey) {
        return undefined;
    }
    const inner = params.streamFn;
    return async (model, context, options) => {
        const cacheConfig = buildManagedGooglePromptCacheConfig(context, options);
        const cachedContent = await ensureGooglePromptCache({
            apiKey,
            cacheConfigDigest: cacheConfig.cacheConfigDigest,
            cacheRetention: resolvedRetention,
            model: params.model,
            provider: params.provider,
            sessionManager: params.sessionManager,
            signal: params.signal,
            systemPrompt,
            tools: cacheConfig.tools,
            toolConfig: cacheConfig.toolConfig,
        }, deps);
        if (!cachedContent) {
            log.debug(`google prompt cache unavailable for ${params.provider}/${params.modelId}; continuing without cachedContent`);
            return inner(model, context, options);
        }
        return streamWithPayloadPatch(inner, model, buildManagedContextForCachedContent(context), options, (payload) => {
            payload.cachedContent = cachedContent;
        });
    };
}
