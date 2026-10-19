export const NextWorkWebSearchErrorCode = {
  InvalidQuery: 'INVALID_QUERY',
  Unauthorized: 'UNAUTHORIZED',
  Unavailable: 'DOUBAO_UNAVAILABLE',
  Timeout: 'SEARCH_TIMEOUT',
  RateLimited: 'RATE_LIMITED',
  QuotaExceeded: 'QUOTA_EXCEEDED',
  Internal: 'INTERNAL_ERROR',
} as const;

export type NextWorkWebSearchErrorCode =
  typeof NextWorkWebSearchErrorCode[keyof typeof NextWorkWebSearchErrorCode];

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

const buildWebSearchErrorResponse = (
  code: NextWorkWebSearchErrorCode,
  message: string,
  retryable: boolean,
): NextWorkWebSearchResponse => ({
  success: false,
  error: { code, message, retryable },
});

const mapHttpError = (status: number): NextWorkWebSearchResponse => {
  if (status === 400) {
    return buildWebSearchErrorResponse(
      NextWorkWebSearchErrorCode.InvalidQuery,
      'Web search request was rejected',
      false,
    );
  }
  if (status === 401 || status === 403) {
    return buildWebSearchErrorResponse(
      NextWorkWebSearchErrorCode.Unauthorized,
      'Web search authorization failed',
      false,
    );
  }
  if (status === 408 || status === 504) {
    return buildWebSearchErrorResponse(
      NextWorkWebSearchErrorCode.Timeout,
      'Web search request timed out',
      true,
    );
  }
  if (status === 429) {
    return buildWebSearchErrorResponse(
      NextWorkWebSearchErrorCode.RateLimited,
      'Web search is rate limited',
      true,
    );
  }
  if (status === 502 || status === 503) {
    return buildWebSearchErrorResponse(
      NextWorkWebSearchErrorCode.Unavailable,
      'Web search service is temporarily unavailable',
      true,
    );
  }
  return buildWebSearchErrorResponse(
    NextWorkWebSearchErrorCode.Internal,
    'Web search backend returned an invalid response',
    true,
  );
};

export const createNextWorkWebSearchHandler = (deps: NextWorkWebSearchDeps) => {
  return async (input: NextWorkWebSearchRequest): Promise<NextWorkWebSearchResponse> => {
    const request = normalizeNextWorkWebSearchRequest(input);
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    try {
      const baseUrl = deps.getBaseUrl().replace(/\/+$/, '');
      const response = await deps.fetchWithAuth(`${baseUrl}${WEB_SEARCH_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
        signal: controller.signal,
      });
      const body = await readJsonObject(response);

      // Preserve structured business errors whether the backend transports
      // them as HTTP 200 or as their equivalent 4xx/5xx status.
      if (body?.success === false) {
        return body as NextWorkWebSearchResponse;
      }
      if (!response.ok) {
        return mapHttpError(response.status);
      }
      if (body?.success !== true) {
        return buildWebSearchErrorResponse(
          NextWorkWebSearchErrorCode.Internal,
          'Web search backend returned an invalid response',
          true,
        );
      }

      return body as NextWorkWebSearchResponse;
    } catch {
      if (timedOut) {
        return buildWebSearchErrorResponse(
          NextWorkWebSearchErrorCode.Timeout,
          'Web search request timed out',
          true,
        );
      }
      return buildWebSearchErrorResponse(
        NextWorkWebSearchErrorCode.Unavailable,
        'Web search service is temporarily unavailable',
        true,
      );
    } finally {
      clearTimeout(timeout);
    }
  };
};
