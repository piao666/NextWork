/** Preflights local model-provider endpoints before scheduled cron runner startup. */
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { isLocalProviderBaseUrl } from "../../agents/model-provider-local.js";
import { formatErrorMessageWithCode } from "../../infra/errors.js";
import { fetchWithSsrFGuard } from "../../infra/net/fetch-guard.js";
const PREFLIGHT_CACHE_TTL_MS = 5 * 60000;
const PREFLIGHT_TIMEOUT_MS = 2500;
const MAX_PREFLIGHT_ERROR_CAUSE_DEPTH = 8;
const MAX_PREFLIGHT_ERROR_CHARS = 1000;
const preflightCache = new Map();
function resolveProviderConfig(cfg, provider) {
    const providers = cfg.models?.providers;
    if (!providers) {
        return undefined;
    }
    const direct = providers[provider];
    if (direct) {
        return direct;
    }
    const normalized = normalizeProviderId(provider);
    return Object.entries(providers).find(([key]) => normalizeProviderId(key) === normalized)?.[1];
}
function normalizeBaseUrl(value) {
    if (typeof value !== "string") {
        return undefined;
    }
    const trimmed = value.trim().replace(/\/+$/, "");
    return trimmed ? trimmed : undefined;
}
function normalizeProbeApi(providerConfig) {
    const api = normalizeLowercaseStringOrEmpty(providerConfig.api);
    return api === "ollama" || api === "openai-completions" ? api : undefined;
}
function buildProbeUrl(api, baseUrl) {
    if (api === "ollama") {
        return `${baseUrl}/api/tags`;
    }
    return `${baseUrl}/models`;
}
function buildLocalProviderSsrFPolicy(baseUrl) {
    try {
        const parsed = new URL(baseUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return undefined;
        }
        return {
            // Local-provider probes intentionally allow private hosts, but only the
            // exact hostname from the configured provider base URL.
            hostnameAllowlist: [parsed.hostname],
            allowPrivateNetwork: true,
        };
    }
    catch {
        return undefined;
    }
}
function readErrorProperty(error, key) {
    if ((typeof error !== "object" && typeof error !== "function") || error === null) {
        return undefined;
    }
    try {
        return error[key];
    }
    catch {
        return undefined;
    }
}
function collectPreflightErrorCauseChain(error) {
    const chain = [];
    const seen = new Set();
    let current = error;
    while (current !== undefined &&
        current !== null &&
        chain.length < MAX_PREFLIGHT_ERROR_CAUSE_DEPTH &&
        !seen.has(current)) {
        seen.add(current);
        chain.push(current);
        current = readErrorProperty(current, "cause");
    }
    return chain;
}
function formatPreflightError(error) {
    const causeChain = collectPreflightErrorCauseChain(error);
    const causeDetails = formatErrorMessageWithCode(error);
    // fetchWithSsrFGuard propagates only its owned deadline as TimeoutError.
    const classified = causeChain.some((candidate) => readErrorProperty(candidate, "name") === "TimeoutError")
        ? `Local provider preflight exceeded its configured ${PREFLIGHT_TIMEOUT_MS}ms deadline | ${causeDetails}`
        : causeDetails;
    return classified.length <= MAX_PREFLIGHT_ERROR_CHARS
        ? classified
        : `${truncateUtf16Safe(classified, MAX_PREFLIGHT_ERROR_CHARS - 1)}…`;
}
function formatUnavailableReason(params) {
    return [
        `This automation uses ${params.provider}/${params.model} but the local provider preflight failed at ${params.baseUrl}.`,
        `The candidate is unavailable for this run; OpenClaw will retry its provider preflight on a later scheduled run.`,
        `Last error: ${formatPreflightError(params.error)}`,
    ].join(" ");
}
function buildUnavailableResult(params) {
    return {
        status: "unavailable",
        provider: params.provider,
        model: params.model,
        baseUrl: params.baseUrl,
        retryAfterMs: PREFLIGHT_CACHE_TTL_MS,
        reason: formatUnavailableReason({
            provider: params.provider,
            model: params.model,
            baseUrl: params.baseUrl,
            error: params.error,
        }),
    };
}
async function probeLocalProviderEndpoint(params) {
    const { response, release } = await fetchWithSsrFGuard({
        url: buildProbeUrl(params.api, params.baseUrl),
        init: { method: "GET" },
        policy: buildLocalProviderSsrFPolicy(params.baseUrl),
        timeoutMs: PREFLIGHT_TIMEOUT_MS,
        auditContext: "cron-model-provider-preflight",
    });
    try {
        // Any HTTP response means the local endpoint is alive. Auth/model errors
        // still belong to the normal model runner where fallback and diagnostics
        // have the full provider context.
        void response.status;
    }
    finally {
        // Captured responses can tee their body, so awaiting branch cancellation
        // would hang the cron probe; start cancellation before closing the agent.
        if (!response.bodyUsed) {
            void response.body?.cancel().catch(() => undefined);
        }
        await release();
    }
}
/** Checks local model-provider reachability before a scheduled cron run starts. */
export async function preflightCronModelProvider(params) {
    const providerConfig = resolveProviderConfig(params.cfg, params.provider);
    if (!providerConfig) {
        return { status: "available" };
    }
    const baseUrl = normalizeBaseUrl(providerConfig.baseUrl);
    const api = normalizeProbeApi(providerConfig);
    if (!baseUrl || !api || !isLocalProviderBaseUrl(baseUrl)) {
        // Remote/cloud providers should fail in the model runner, not in this cron
        // reachability preflight.
        return { status: "available" };
    }
    const nowMs = params.nowMs ?? Date.now();
    const cacheKey = `${api}\0${baseUrl}`;
    const cached = preflightCache.get(cacheKey);
    if (cached && nowMs - cached.checkedAtMs < PREFLIGHT_CACHE_TTL_MS) {
        // Cache by endpoint, not model: this probe only verifies local server
        // reachability, while model availability is handled by the runner.
        if (cached.result.status === "available") {
            return { status: "available" };
        }
        return buildUnavailableResult({
            provider: params.provider,
            model: params.model,
            baseUrl,
            error: cached.result.error,
        });
    }
    let result;
    try {
        await probeLocalProviderEndpoint({ api, baseUrl });
        result = { status: "available" };
    }
    catch (error) {
        result = { status: "unavailable", error };
    }
    preflightCache.set(cacheKey, { checkedAtMs: nowMs, result });
    if (result.status === "available") {
        return { status: "available" };
    }
    return buildUnavailableResult({
        provider: params.provider,
        model: params.model,
        baseUrl,
        error: result.error,
    });
}
/** Clears the local-provider preflight cache for deterministic tests. */
export function resetCronModelProviderPreflightCacheForTest() {
    preflightCache.clear();
}
