/** Preflights local model-provider endpoints before scheduled cron runner startup. */
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { isLocalProviderBaseUrl } from "../../agents/model-provider-local.js";
import type { ModelProviderConfig } from "../../config/types.models.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { formatErrorMessageWithCode } from "../../infra/errors.js";
import { fetchWithSsrFGuard } from "../../infra/net/fetch-guard.js";
import type { SsrFPolicy } from "../../infra/net/ssrf.js";
import { logDebug } from "../../logger.js";

const PREFLIGHT_CACHE_TTL_MS = 5 * 60_000;
const PREFLIGHT_TIMEOUT_MS = 2_500;
// A starved deadline timer retries once with a wider budget before the local
// provider is declared unavailable. Concurrent cron startup work (skill
// filtering, config sync) can push a 2.5s timer several seconds late while the
// endpoint itself answers immediately.
const PREFLIGHT_TIMEOUT_RETRY_MS = 6_000;
// Deadline failures are transient event-loop pressure inside the gateway, not a
// dead endpoint, so they must not poison the endpoint for the full 5-minute
// window: every later scheduled run in that window would fast-fail without a
// probe. Reachability failures (connection refused et al.) stay cached.
const PREFLIGHT_TIMEOUT_CACHE_TTL_MS = 5_000;
const MAX_PREFLIGHT_ERROR_CAUSE_DEPTH = 8;
const MAX_PREFLIGHT_ERROR_CHARS = 1_000;

type PreflightApi = "ollama" | "openai-completions";

/** Local provider reachability result used to skip cron runs before runner startup. */
export type CronModelProviderPreflightResult =
  | { status: "available" }
  | {
      status: "unavailable";
      reason: string;
      provider: string;
      model: string;
      baseUrl: string;
      retryAfterMs: number;
    };

type EndpointPreflightResult =
  | { status: "available" }
  | {
      status: "unavailable";
      error: unknown;
      /** Budget the failing probe ran under; widths differ on the retry path. */
      timeoutMs: number;
    };

type CachedEndpointPreflightResult = {
  checkedAtMs: number;
  result: EndpointPreflightResult;
  ttlMs: number;
};

const preflightCache = new Map<string, CachedEndpointPreflightResult>();

function resolveProviderConfig(
  cfg: OpenClawConfig,
  provider: string,
): ModelProviderConfig | undefined {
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

function normalizeBaseUrl(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim().replace(/\/+$/, "");
  return trimmed ? trimmed : undefined;
}

function normalizeProbeApi(providerConfig: ModelProviderConfig): PreflightApi | undefined {
  const api = normalizeLowercaseStringOrEmpty(providerConfig.api);
  return api === "ollama" || api === "openai-completions" ? api : undefined;
}

function buildProbeUrl(api: PreflightApi, baseUrl: string): string {
  if (api === "ollama") {
    return `${baseUrl}/api/tags`;
  }
  return `${baseUrl}/models`;
}

function buildLocalProviderSsrFPolicy(baseUrl: string): SsrFPolicy | undefined {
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
  } catch {
    return undefined;
  }
}

function readErrorProperty(error: unknown, key: "cause" | "code" | "message" | "name"): unknown {
  if ((typeof error !== "object" && typeof error !== "function") || error === null) {
    return undefined;
  }
  try {
    return (error as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function collectPreflightErrorCauseChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (
    current !== undefined &&
    current !== null &&
    chain.length < MAX_PREFLIGHT_ERROR_CAUSE_DEPTH &&
    !seen.has(current)
  ) {
    seen.add(current);
    chain.push(current);
    current = readErrorProperty(current, "cause");
  }
  return chain;
}

function isPreflightDeadlineError(error: unknown): boolean {
  // fetchWithSsrFGuard propagates only its owned deadline as TimeoutError.
  return collectPreflightErrorCauseChain(error).some(
    (candidate) => readErrorProperty(candidate, "name") === "TimeoutError",
  );
}

function formatPreflightError(error: unknown, timeoutMs: number): string {
  const causeDetails = formatErrorMessageWithCode(error);
  const classified = isPreflightDeadlineError(error)
    ? `Local provider preflight exceeded its configured ${timeoutMs}ms deadline | ${causeDetails}`
    : causeDetails;
  return classified.length <= MAX_PREFLIGHT_ERROR_CHARS
    ? classified
    : `${truncateUtf16Safe(classified, MAX_PREFLIGHT_ERROR_CHARS - 1)}…`;
}

function formatUnavailableReason(params: {
  provider: string;
  model: string;
  baseUrl: string;
  error: unknown;
  timeoutMs: number;
}): string {
  return [
    `This automation uses ${params.provider}/${params.model} but the local provider preflight failed at ${params.baseUrl}.`,
    `The candidate is unavailable for this run; OpenClaw will retry its provider preflight on a later scheduled run.`,
    `Last error: ${formatPreflightError(params.error, params.timeoutMs)}`,
  ].join(" ");
}

function buildUnavailableResult(params: {
  provider: string;
  model: string;
  baseUrl: string;
  error: unknown;
  timeoutMs: number;
  ttlMs: number;
}): CronModelProviderPreflightResult {
  return {
    status: "unavailable",
    provider: params.provider,
    model: params.model,
    baseUrl: params.baseUrl,
    retryAfterMs: params.ttlMs,
    reason: formatUnavailableReason({
      provider: params.provider,
      model: params.model,
      baseUrl: params.baseUrl,
      error: params.error,
      timeoutMs: params.timeoutMs,
    }),
  };
}

async function probeLocalProviderEndpoint(params: {
  api: PreflightApi;
  baseUrl: string;
  timeoutMs: number;
}): Promise<void> {
  const { response, release } = await fetchWithSsrFGuard({
    url: buildProbeUrl(params.api, params.baseUrl),
    init: { method: "GET" },
    policy: buildLocalProviderSsrFPolicy(params.baseUrl),
    timeoutMs: params.timeoutMs,
    auditContext: "cron-model-provider-preflight",
  });
  try {
    // Any HTTP response means the local endpoint is alive. Auth/model errors
    // still belong to the normal model runner where fallback and diagnostics
    // have the full provider context.
    void response.status;
  } finally {
    // Captured responses can tee their body, so awaiting branch cancellation
    // would hang the cron probe; start cancellation before closing the agent.
    if (!response.bodyUsed) {
      void response.body?.cancel().catch(() => undefined);
    }
    await release();
  }
}

/** Checks local model-provider reachability before a scheduled cron run starts. */
export async function preflightCronModelProvider(params: {
  cfg: OpenClawConfig;
  provider: string;
  model: string;
  nowMs?: number;
}): Promise<CronModelProviderPreflightResult> {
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
  if (cached && nowMs - cached.checkedAtMs < cached.ttlMs) {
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
      timeoutMs: cached.result.timeoutMs,
      ttlMs: cached.ttlMs,
    });
  }

  let result: EndpointPreflightResult;
  try {
    await probeLocalProviderEndpoint({ api, baseUrl, timeoutMs: PREFLIGHT_TIMEOUT_MS });
    result = { status: "available" };
  } catch (error) {
    if (isPreflightDeadlineError(error)) {
      // The deadline timer itself can be starved by gateway startup work while
      // the endpoint is healthy; retry once with a wider budget before failing.
      logDebug(
        `cron model preflight deadline reached; retrying with an extended ${PREFLIGHT_TIMEOUT_RETRY_MS}ms budget at ${buildProbeUrl(api, baseUrl)}`,
      );
      try {
        await probeLocalProviderEndpoint({
          api,
          baseUrl,
          timeoutMs: PREFLIGHT_TIMEOUT_RETRY_MS,
        });
        result = { status: "available" };
      } catch (retryError) {
        result = { status: "unavailable", error: retryError, timeoutMs: PREFLIGHT_TIMEOUT_RETRY_MS };
      }
    } else {
      result = { status: "unavailable", error, timeoutMs: PREFLIGHT_TIMEOUT_MS };
    }
  }
  const ttlMs =
    result.status === "unavailable" && isPreflightDeadlineError(result.error)
      ? PREFLIGHT_TIMEOUT_CACHE_TTL_MS
      : PREFLIGHT_CACHE_TTL_MS;
  preflightCache.set(cacheKey, { checkedAtMs: nowMs, result, ttlMs });
  if (result.status === "available") {
    return { status: "available" };
  }
  return buildUnavailableResult({
    provider: params.provider,
    model: params.model,
    baseUrl,
    error: result.error,
    timeoutMs: result.timeoutMs,
    ttlMs,
  });
}

/** Clears the local-provider preflight cache for deterministic tests. */
export function resetCronModelProviderPreflightCacheForTest(): void {
  preflightCache.clear();
}
