export const NextWorkWebSearchErrorCode = {
  InvalidQuery: 'INVALID_QUERY',
  Unauthorized: 'UNAUTHORIZED',
  Unavailable: 'DOUBAO_UNAVAILABLE',
  Timeout: 'SEARCH_TIMEOUT',
  RateLimited: 'RATE_LIMITED',
  QuotaExceeded: 'QUOTA_EXCEEDED',
  Internal: 'INTERNAL_ERROR',
} as const;

export type NextWorkWebSearchRequest = {
  query: string;
  count?: number;
  language?: string;
  country?: string;
  freshness?: string;
};

export type NextWorkWebSearchResponse = Record<string, unknown> & {
  success: boolean;
};

type NextWorkWebSearchDeps = {
  fetchWithAuth: (url: string, options?: RequestInit) => Promise<Response>;
  getBaseUrl: () => string;
  timeoutMs?: number;
};

const WEB_SEARCH_PATH = '/api/web-search';
const DEFAULT_COUNT = 5;
const MAX_QUERY_LENGTH = 100;
const DEFAULT_TIMEOUT_MS = 20_000;
const ALLOWED_FRESHNESS = new Set(['day', 'week', 'month', 'year']);

const normalizeOptionalString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  return value.trim() || undefined;
};

export const normalizeNextWorkWebSearchRequest = (
  input: NextWorkWebSearchRequest,
): NextWorkWebSearchRequest => {
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  if (!query || query.length > MAX_QUERY_LENGTH) {
    throw new Error(NextWorkWebSearchErrorCode.InvalidQuery);
  }

  const rawCount = typeof input.count === 'number' && Number.isFinite(input.count)
    ? Math.trunc(input.count)
    : DEFAULT_COUNT;
  const freshness = normalizeOptionalString(input.freshness)?.toLowerCase();

  return {
    query,
    count: Math.min(10, Math.max(1, rawCount)),
    ...(normalizeOptionalString(input.language)
      ? { language: normalizeOptionalString(input.language) }
      : {}),
    ...(normalizeOptionalString(input.country)
      ? { country: normalizeOptionalString(input.country) }
      : {}),
    ...(freshness && ALLOWED_FRESHNESS.has(freshness) ? { freshness } : {}),
  };
};

const readJsonObject = async (response: Response): Promise<Record<string, unknown> | null> => {
  try {
    const body = await response.json();
    return body && typeof body === 'object' && !Array.isArray(body)
      ? body as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
};

export const createNextWorkWebSearchHandler = (deps: NextWorkWebSearchDeps) => {
  return async (input: NextWorkWebSearchRequest): Promise<NextWorkWebSearchResponse> => {
    const request = normalizeNextWorkWebSearchRequest(input);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    try {
      const baseUrl = deps.getBaseUrl().replace(/\/+$/, '');
      const response = await deps.fetchWithAuth(`${baseUrl}${WEB_SEARCH_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
        signal: controller.signal,
      });
      const body = await readJsonObject(response);

      if (!response.ok || typeof body?.success !== 'boolean') {
        throw new Error(`Web search backend returned HTTP ${response.status}`);
      }

      return body as NextWorkWebSearchResponse;
    } finally {
      clearTimeout(timeout);
    }
  };
};
