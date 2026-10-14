import { LogReporterEndpoint } from '../../shared/analytics/constants';
import { EnterpriseAuthEndpoint } from '../../shared/auth/enterpriseAuth';

const LOG_PREVIEW_MAX_CHARS = 400;
const MAX_LOG_ARRAY_ITEMS = 10;
const MAX_LOG_OBJECT_KEYS = 20;
const REDACTED_VALUE = '[redacted]';
const CIRCULAR_VALUE = '[circular]';
const TRUNCATED_ITEMS_KEY = '__truncatedItems';
const TRUNCATED_KEYS_KEY = '__truncatedKeys';

const URL_IN_TEXT_PATTERN = /https?:\/\/[^\s"'<>]+/gi;
const BEARER_TOKEN_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const AUTHORIZATION_LINE_PATTERN = /\b(Proxy-Authorization|Authorization)\s*:\s*[^\r\n]+/gi;
const INLINE_SECRET_PATTERN = /\b(api[-_]?key|access[-_]?token|refresh[-_]?token|secret|password|cookie)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi;

export const SENSITIVE_LOG_KEY_PATTERN = /(api[-_]?key|token|secret|password|authorization|cookie|session|refresh[-_]?token|access[-_]?token)/i;

function sanitizeUrlMatch(value: string): string {
  const trailingMatch = value.match(/[),.;:]+$/);
  const trailing = trailingMatch?.[0] ?? '';
  const candidate = trailing ? value.slice(0, -trailing.length) : value;
  return `${sanitizeUrlForLog(candidate)}${trailing}`;
}

/**
 * Redact credentials embedded in free-form output from child processes and
 * libraries. Structured redaction alone cannot protect strings such as
 * `Authorization: Bearer ...` or signed media URLs.
 */
export function sanitizeTextForLog(value: string): string {
  return value
    .replace(URL_IN_TEXT_PATTERN, sanitizeUrlMatch)
    .replace(AUTHORIZATION_LINE_PATTERN, '$1: [redacted]')
    .replace(BEARER_TOKEN_PATTERN, 'Bearer [redacted]')
    .replace(INLINE_SECRET_PATTERN, '$1=[redacted]');
}

const TRANSPORT_ERROR_TEXT_PATTERNS = [
  /fetch failed/i,
  /\bECONN(?:ABORTED|REFUSED|RESET)\b/i,
  /\bENOTFOUND\b/i,
  /\bEAI_AGAIN\b/i,
  /\bETIMEDOUT\b/i,
  /network error/i,
  /socket hang up/i,
  /connection refused/i,
  /connection reset/i,
  /timed out/i,
  /certificate/i,
  /tls/i,
] as const;

function sanitizeForLogInternal(value: unknown, seen: WeakSet<object>, keyName?: string): unknown {
  if (typeof value === 'string') {
    return SENSITIVE_LOG_KEY_PATTERN.test(keyName || '')
      ? REDACTED_VALUE
      : truncateForLog(sanitizeTextForLog(value));
  }

  if (
    value === null
    || value === undefined
    || typeof value === 'number'
    || typeof value === 'boolean'
  ) {
    return value;
  }

  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (Array.isArray(value)) {
    const next = value
      .slice(0, MAX_LOG_ARRAY_ITEMS)
      .map((item) => sanitizeForLogInternal(item, seen));
    if (value.length > MAX_LOG_ARRAY_ITEMS) {
      next.push(`${TRUNCATED_ITEMS_KEY}:${value.length - MAX_LOG_ARRAY_ITEMS}`);
    }
    return next;
  }

  if (typeof value === 'object') {
    if (seen.has(value)) {
      return CIRCULAR_VALUE;
    }
    seen.add(value);

    if (value instanceof Error) {
      const error: Record<string, unknown> = {
        name: value.name,
        message: sanitizeTextForLog(value.message),
      };
      if (value.stack) error.stack = sanitizeTextForLog(value.stack);
      for (const [entryKey, entryValue] of Object.entries(value)) {
        error[entryKey] = sanitizeForLogInternal(entryValue, seen, entryKey);
      }
      return error;
    }

    if (value instanceof URL) {
      return sanitizeUrlForLog(value.toString());
    }

    if (value instanceof Date) {
      return value.toISOString();
    }

    const entries = Object.entries(value as Record<string, unknown>);
    const next: Record<string, unknown> = {};
    for (const [entryKey, entryValue] of entries.slice(0, MAX_LOG_OBJECT_KEYS)) {
      next[entryKey] = sanitizeForLogInternal(entryValue, seen, entryKey);
    }
    if (entries.length > MAX_LOG_OBJECT_KEYS) {
      next[TRUNCATED_KEYS_KEY] = entries.length - MAX_LOG_OBJECT_KEYS;
    }
    return next;
  }

  return String(value);
}

/** Sanitize values before they reach either terminal output or log files. */
export function sanitizeLogArguments(values: unknown[]): unknown[] {
  return values.map((value) => sanitizeForLogInternal(value, new WeakSet<object>()));
}

export function truncateForLog(value: string, maxChars = LOG_PREVIEW_MAX_CHARS): string {
  return value.length <= maxChars ? value : `${value.slice(0, maxChars)}…`;
}

export function serializeForLog(value: unknown, maxChars = LOG_PREVIEW_MAX_CHARS): string {
  try {
    const sanitized = sanitizeForLogInternal(value, new WeakSet<object>());
    return truncateForLog(JSON.stringify(sanitized), maxChars);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return truncateForLog(`"[log-serialization-failed:${message}]"`, maxChars);
  }
}

export function serializeApiPayloadForLog(url: string, payload: unknown): string {
  try {
    const pathname = new URL(url).pathname;
    if (pathname.startsWith('/admin-api/system/auth/')
      || pathname.startsWith('/api/auth/')
      || pathname === EnterpriseAuthEndpoint.UpdateOwnPassword
      || pathname === EnterpriseAuthEndpoint.User) {
      return REDACTED_VALUE;
    }
    if (typeof payload === 'string') {
      try {
        return serializeForLog(JSON.parse(payload));
      } catch {
        return REDACTED_VALUE;
      }
    }
    return serializeForLog(payload);
  } catch {
    return REDACTED_VALUE;
  }
}

// Usage-analytics beacons are fire-and-forget and arrive dozens to hundreds of
// times a day; the reporter already writes its own one-line trace per event,
// so the generic request/response logging would only duplicate it.
const ANALYTICS_ENDPOINT = new URL(LogReporterEndpoint.YoudaoAnalyzer);

export function isAnalyticsEndpointUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === ANALYTICS_ENDPOINT.origin && url.pathname === ANALYTICS_ENDPOINT.pathname;
  } catch {
    return false;
  }
}

export function sanitizeUrlForLog(value: string): string {
  try {
    const url = new URL(value);
    const hasQuery = Boolean(url.search);
    const hasHash = Boolean(url.hash);
    url.search = '';
    url.hash = '';
    return `${url.href}${hasQuery ? '?[redacted]' : ''}${hasHash ? '#[redacted]' : ''}`;
  } catch {
    return '[invalid-url]';
  }
}

export function looksLikeTransportErrorText(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) {
    return false;
  }
  return TRANSPORT_ERROR_TEXT_PATTERNS.some((pattern) => pattern.test(normalized));
}
