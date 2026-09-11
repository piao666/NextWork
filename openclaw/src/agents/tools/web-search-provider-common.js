/**
 * Shared web-search provider helpers.
 *
 * Handles provider config, credential normalization, guarded endpoint calls, caching, and filters.
 */
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { normalizeResolvedSecretInputString } from "../../config/types.secrets.js";
import { createLazyImportLoader } from "../../shared/lazy-promise.js";
import { normalizeSecretInput } from "../../utils/normalize-secret-input.js";
import { createProviderErrorTextRedactor } from "../provider-http-errors.js";
import { DEFAULT_CACHE_TTL_MINUTES, DEFAULT_TIMEOUT_SECONDS, normalizeCacheKey, readCache, readResponseText, resolveCacheTtlMs, resolveTimeoutSeconds, writeCache, } from "./web-shared.js";
const webGuardedFetchLoader = createLazyImportLoader(() => import("./web-guarded-fetch.js"));
export const DEFAULT_SEARCH_COUNT = 5;
export const MAX_SEARCH_COUNT = 10;
const SEARCH_CACHE = new Map();
export function resolveSearchTimeoutSeconds(searchConfig) {
    return resolveTimeoutSeconds(searchConfig?.timeoutSeconds, DEFAULT_TIMEOUT_SECONDS);
}
export function resolveSearchCacheTtlMs(searchConfig) {
    return resolveCacheTtlMs(searchConfig?.cacheTtlMinutes, DEFAULT_CACHE_TTL_MINUTES);
}
export function resolveSearchCount(value, fallback) {
    const parsed = typeof value === "number" && Number.isFinite(value) ? value : fallback;
    const clamped = Math.max(1, Math.min(MAX_SEARCH_COUNT, Math.floor(parsed)));
    return clamped;
}
export function readConfiguredSecretString(value, path) {
    return normalizeSecretInput(normalizeResolvedSecretInputString({ value, path })) || undefined;
}
export function readProviderEnvValue(envVars) {
    for (const envVar of envVars) {
        const value = normalizeSecretInput(process.env[envVar]);
        if (value) {
            return value;
        }
    }
    return undefined;
}
export async function withTrustedWebSearchEndpoint(params, run) {
    const { withTrustedWebToolsEndpoint } = await webGuardedFetchLoader.load();
    return withTrustedWebToolsEndpoint(params, async ({ response }) => run(response));
}
export async function withSelfHostedWebSearchEndpoint(params, run) {
    const { withSelfHostedWebToolsEndpoint } = await webGuardedFetchLoader.load();
    return withSelfHostedWebToolsEndpoint(params, async ({ response }) => run(response));
}
export async function postTrustedWebToolsJson(params, parseResponse) {
    const headers = new Headers(params.extraHeaders);
    headers.set("Accept", "application/json");
    headers.set("Authorization", `Bearer ${params.apiKey}`);
    headers.set("Content-Type", "application/json");
    return withTrustedWebSearchEndpoint({
        url: params.url,
        timeoutSeconds: params.timeoutSeconds,
        signal: params.signal,
        init: {
            method: "POST",
            headers,
            body: JSON.stringify(params.body),
        },
    }, async (response) => {
        if (!response.ok) {
            return await throwWebSearchApiError(response, params.errorLabel, {
                headers,
                maxBytes: params.maxErrorBytes,
                signal: params.signal,
            });
        }
        return await parseResponse(response);
    });
}
export async function throwWebSearchApiError(res, providerLabel, request) {
    const detail = await readResponseText(res, { maxBytes: request?.maxBytes ?? 64000 });
    // Best-effort error-body reads must not turn caller cancellation into a provider failure.
    request?.signal?.throwIfAborted();
    const redact = createProviderErrorTextRedactor({
        headers: new Headers(request?.headers),
        defaultAuthHeader: "Authorization",
        defaultAuthPrefix: "Bearer ",
    });
    const message = redact(detail.text || res.statusText, {
        truncated: Boolean(detail.text) && detail.truncated,
    });
    throw new Error(`${providerLabel} API error (${res.status}): ${message}`);
}
export function resolveSiteName(url) {
    if (!url) {
        return undefined;
    }
    try {
        return new URL(url).hostname;
    }
    catch {
        return undefined;
    }
}
const BRAVE_FRESHNESS_SHORTCUTS = new Set(["pd", "pw", "pm", "py"]);
const BRAVE_FRESHNESS_RANGE = /^(\d{4}-\d{2}-\d{2})to(\d{4}-\d{2}-\d{2})$/;
const PERPLEXITY_RECENCY_VALUES = new Set(["day", "week", "month", "year"]);
export const FRESHNESS_TO_RECENCY = {
    pd: "day",
    pw: "week",
    pm: "month",
    py: "year",
};
const RECENCY_TO_FRESHNESS = {
    day: "pd",
    week: "pw",
    month: "pm",
    year: "py",
};
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const PERPLEXITY_DATE_PATTERN = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
function isValidIsoDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }
    const [year, month, day] = value.split("-").map((part) => Number.parseInt(part, 10));
    if (year === undefined || month === undefined || day === undefined) {
        return false;
    }
    const date = new Date(Date.UTC(year, month - 1, day));
    return (date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day);
}
export function isoToPerplexityDate(iso) {
    const match = iso.match(ISO_DATE_PATTERN);
    if (!match) {
        return undefined;
    }
    const [, year, month, day] = match;
    if (year === undefined || month === undefined || day === undefined) {
        return undefined;
    }
    return `${Number.parseInt(month, 10)}/${Number.parseInt(day, 10)}/${year}`;
}
/** Accepts ISO dates plus Perplexity `M/D/YYYY` dates and returns canonical ISO dates. */
export function normalizeToIsoDate(value) {
    const trimmed = value.trim();
    if (ISO_DATE_PATTERN.test(trimmed)) {
        return isValidIsoDate(trimmed) ? trimmed : undefined;
    }
    const match = trimmed.match(PERPLEXITY_DATE_PATTERN);
    if (match) {
        const [, month, day, year] = match;
        if (year === undefined || month === undefined || day === undefined) {
            return undefined;
        }
        const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
        return isValidIsoDate(iso) ? iso : undefined;
    }
    return undefined;
}
/** Parses optional date range filters and returns provider-facing validation errors. */
export function parseIsoDateRange(params) {
    const docs = params.docs ?? "https://docs.openclaw.ai/tools/web";
    const dateAfter = params.rawDateAfter ? normalizeToIsoDate(params.rawDateAfter) : undefined;
    if (params.rawDateAfter && !dateAfter) {
        return {
            error: "invalid_date",
            message: params.invalidDateAfterMessage,
            docs,
        };
    }
    const dateBefore = params.rawDateBefore ? normalizeToIsoDate(params.rawDateBefore) : undefined;
    if (params.rawDateBefore && !dateBefore) {
        return {
            error: "invalid_date",
            message: params.invalidDateBeforeMessage,
            docs,
        };
    }
    if (dateAfter && dateBefore && dateAfter > dateBefore) {
        return {
            error: "invalid_date_range",
            message: params.invalidDateRangeMessage,
            docs,
        };
    }
    return { dateAfter, dateBefore };
}
/** Converts shared freshness names into provider-specific Brave or Perplexity values. */
export function normalizeFreshness(value, provider) {
    if (!value) {
        return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return undefined;
    }
    const lower = normalizeLowercaseStringOrEmpty(trimmed);
    if (BRAVE_FRESHNESS_SHORTCUTS.has(lower)) {
        const recency = FRESHNESS_TO_RECENCY[lower];
        return provider === "brave" ? lower : recency;
    }
    if (PERPLEXITY_RECENCY_VALUES.has(lower)) {
        const freshness = RECENCY_TO_FRESHNESS[lower];
        return provider === "perplexity" ? lower : freshness;
    }
    if (provider === "brave") {
        const match = trimmed.match(BRAVE_FRESHNESS_RANGE);
        if (match) {
            const [, start, end] = match;
            // Brave accepts explicit ISO ranges; Perplexity only supports recency buckets here.
            if (start && end && isValidIsoDate(start) && isValidIsoDate(end) && start <= end) {
                return `${start}to${end}`;
            }
        }
    }
    return undefined;
}
/** Parses freshness/date filters while rejecting combinations providers cannot express safely. */
export function parseWebSearchTimeFilters(params) {
    const docs = params.docs ?? "https://docs.openclaw.ai/tools/web";
    const freshness = params.rawFreshness
        ? normalizeFreshness(params.rawFreshness, params.freshnessProvider)
        : undefined;
    if (params.rawFreshness && !freshness) {
        return {
            error: "invalid_freshness",
            message: params.invalidFreshnessMessage,
            docs,
        };
    }
    if (params.rawFreshness && (params.rawDateAfter || params.rawDateBefore)) {
        return {
            error: "conflicting_time_filters",
            message: params.conflictingTimeFiltersMessage ??
                "freshness and date_after/date_before cannot be used together. Use either freshness (day/week/month/year) or a date range (date_after/date_before), not both.",
            docs,
        };
    }
    const parsedDateRange = parseIsoDateRange({
        rawDateAfter: params.rawDateAfter,
        rawDateBefore: params.rawDateBefore,
        invalidDateAfterMessage: params.invalidDateAfterMessage,
        invalidDateBeforeMessage: params.invalidDateBeforeMessage,
        invalidDateRangeMessage: params.invalidDateRangeMessage,
        docs,
    });
    if ("error" in parsedDateRange) {
        return parsedDateRange;
    }
    return freshness
        ? {
            freshness: freshness,
            ...parsedDateRange,
        }
        : parsedDateRange;
}
/** Reads a marked search payload; omitted TTL preserves the stored-expiry SDK contract. */
export function readCachedSearchPayload(cacheKey, ttlMs) {
    const cached = readCache(SEARCH_CACHE, cacheKey, ttlMs);
    return cached ? { ...cached.value, cached: true } : undefined;
}
/** Builds a normalized cache key from provider-specific search dimensions. */
export function buildSearchCacheKey(parts) {
    return normalizeCacheKey(parts.map((part) => (part === undefined ? "default" : String(part))).join(":"));
}
/** Stores one provider search payload with its provider-selected TTL. */
export function writeCachedSearchPayload(cacheKey, payload, ttlMs) {
    writeCache(SEARCH_CACHE, cacheKey, payload, ttlMs);
}
function readUnsupportedSearchFilter(params) {
    for (const name of ["country", "language", "freshness", "date_after", "date_before"]) {
        const value = params[name];
        if (typeof value === "string" && value.trim()) {
            return name;
        }
    }
    return undefined;
}
function describeUnsupportedSearchFilter(name) {
    switch (name) {
        case "country":
            return "country filtering";
        case "language":
            return "language filtering";
        case "freshness":
            return "freshness filtering";
        case "date_after":
        case "date_before":
            return "date_after/date_before filtering";
    }
    throw new Error("Unsupported web search filter");
}
export function buildUnsupportedSearchFilterResponse(params, provider, docs = "https://docs.openclaw.ai/tools/web") {
    const unsupported = readUnsupportedSearchFilter(params);
    if (!unsupported) {
        return undefined;
    }
    const label = describeUnsupportedSearchFilter(unsupported);
    const supportedLabel = unsupported === "date_after" || unsupported === "date_before" ? "date filtering" : label;
    return {
        error: unsupported.startsWith("date_")
            ? "unsupported_date_filter"
            : `unsupported_${unsupported}`,
        message: `${label} is not supported by the ${provider} provider. Only Brave and Perplexity support ${supportedLabel}.`,
        docs,
    };
}
