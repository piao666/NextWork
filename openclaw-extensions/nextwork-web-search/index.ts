import { Type } from '@sinclair/typebox';
import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';
import {
  resolveSiteName,
  type WebSearchProviderPlugin,
  wrapWebContent,
} from 'openclaw/plugin-sdk/provider-web-search';
import { createWebSearchProviderContractFields } from 'openclaw/plugin-sdk/provider-web-search-contract';

type PluginConfig = {
  callbackUrl: string;
  secret: string;
  requestTimeoutMs: number;
};

type BackendSearchResult = {
  title?: unknown;
  url?: unknown;
  snippet?: unknown;
  publishedAt?: unknown;
  source?: unknown;
  authorityLevel?: unknown;
  authorityDescription?: unknown;
};

type BackendResponse = {
  success?: unknown;
  provider?: unknown;
  query?: unknown;
  results?: unknown;
  relatedQueries?: unknown;
  searchTimeMs?: unknown;
  requestId?: unknown;
  answer?: unknown;
  error?: unknown;
};

const PLUGIN_ID = 'nextwork-web-search';
const PROVIDER_ID = 'nextwork';
const DEFAULT_TIMEOUT_MS = 20_000;
const ERROR_CODES = new Set([
  'INVALID_QUERY',
  'UNAUTHORIZED',
  'DOUBAO_UNAVAILABLE',
  'SEARCH_TIMEOUT',
  'RATE_LIMITED',
  'QUOTA_EXCEEDED',
  'INTERNAL_ERROR',
]);

const SearchSchema = Type.Object({
  query: Type.String({
    minLength: 1,
    maxLength: 100,
    description: 'Concise web search query. Include location for weather and other local information.',
  }),
  count: Type.Optional(Type.Integer({
    minimum: 1,
    maximum: 10,
    description: 'Number of results to return (1-10). Default: 5.',
  })),
  language: Type.Optional(Type.String({ description: 'Preferred language, for example zh-CN or en-US.' })),
  country: Type.Optional(Type.String({ description: 'Preferred country or region, for example CN or US.' })),
  freshness: Type.Optional(Type.Union([
    Type.Literal('day'),
    Type.Literal('week'),
    Type.Literal('month'),
    Type.Literal('year'),
  ], { description: 'Optional freshness window.' })),
}, { additionalProperties: false });

const isRecord = (value: unknown): value is Record<string, unknown> => (
  !!value && typeof value === 'object' && !Array.isArray(value)
);

const parsePluginConfig = (value: unknown): PluginConfig => {
  const raw = isRecord(value) ? value : {};
  const requestTimeoutMs = typeof raw.requestTimeoutMs === 'number' && Number.isFinite(raw.requestTimeoutMs)
    ? Math.max(1_000, Math.trunc(raw.requestTimeoutMs))
    : DEFAULT_TIMEOUT_MS;
  return {
    callbackUrl: typeof raw.callbackUrl === 'string' ? raw.callbackUrl.trim() : '',
    secret: typeof raw.secret === 'string' ? raw.secret.trim() : '',
    requestTimeoutMs,
  };
};

const isTrustedLoopbackCallback = (callbackUrl: string): boolean => {
  try {
    const url = new URL(callbackUrl);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && Boolean(url.port);
  } catch {
    return false;
  }
};

const readOptionalString = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() ? value.trim() : undefined
);

const readBackendError = (value: unknown): { code: string; retryable?: boolean } => {
  if (!isRecord(value)) return { code: 'INTERNAL_ERROR' };
  const code = readOptionalString(value.code)?.toUpperCase();
  return {
    code: code && ERROR_CODES.has(code) ? code : 'INTERNAL_ERROR',
    ...(typeof value.retryable === 'boolean' ? { retryable: value.retryable } : {}),
  };
};

const normalizeResult = (value: BackendSearchResult): Record<string, unknown> | null => {
  const url = readOptionalString(value.url);
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  } catch {
    return null;
  }

  const title = readOptionalString(value.title) ?? url;
  const snippet = readOptionalString(value.snippet) ?? '';
  const source = readOptionalString(value.source);
  const publishedAt = readOptionalString(value.publishedAt);
  const authorityDescription = readOptionalString(value.authorityDescription);
  const authorityLevel = typeof value.authorityLevel === 'number' && Number.isFinite(value.authorityLevel)
    ? value.authorityLevel
    : undefined;

  return {
    title: wrapWebContent(title, 'web_search'),
    url,
    snippet: snippet ? wrapWebContent(snippet, 'web_search') : '',
    siteName: source ? wrapWebContent(source, 'web_search') : resolveSiteName(url) || undefined,
    ...(publishedAt ? { publishedAt } : {}),
    ...(authorityLevel !== undefined ? { authorityLevel } : {}),
    ...(authorityDescription
      ? { authorityDescription: wrapWebContent(authorityDescription, 'web_search') }
      : {}),
  };
};

const callSearchBridge = async (
  config: PluginConfig,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> => {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(new Error('KoniKoni web search timed out')), config.requestTimeoutMs);

  try {
    signal?.throwIfAborted();
    const response = await fetch(config.callbackUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-mcp-bridge-secret': config.secret,
      },
      body: JSON.stringify(args),
      signal: controller.signal,
    });
    const body = await response.json() as BackendResponse;
    signal?.throwIfAborted();

    if (!response.ok || body.success !== true) {
      const error = readBackendError(body.error);
      const retryability = error.retryable === undefined ? '' : `; retryable=${error.retryable}`;
      const nextAction = error.retryable
        ? 'Retry once with a concise query, then use the browser tool if it still fails.'
        : 'Do not retry this provider; use the browser tool for this search.';
      throw new Error(`KoniKoni web search failed (${error.code}${retryability}). ${nextAction}`);
    }

    const results = Array.isArray(body.results)
      ? body.results
          .filter(isRecord)
          .map(result => normalizeResult(result))
          .filter((result): result is Record<string, unknown> => result !== null)
      : [];
    const answer = readOptionalString(body.answer);

    return {
      query: readOptionalString(body.query) ?? readOptionalString(args.query) ?? '',
      provider: readOptionalString(body.provider) ?? 'doubao',
      count: results.length,
      tookMs: typeof body.searchTimeMs === 'number' ? body.searchTimeMs : undefined,
      requestId: readOptionalString(body.requestId),
      externalContent: {
        untrusted: true,
        source: 'web_search',
        provider: 'doubao',
        wrapped: true,
      },
      results,
      ...(answer ? { answer: wrapWebContent(answer, 'web_search') } : {}),
    };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
};

export const createNextWorkWebSearchProvider = (config: PluginConfig): WebSearchProviderPlugin => ({
  id: PROVIDER_ID,
  label: 'KoniKoni Search',
  hint: 'Managed Doubao web search through the authenticated KoniKoni service',
  requiresCredential: false,
  envVars: [],
  placeholder: '(managed by KoniKoni)',
  signupUrl: 'https://nextclaw.youdao.com/',
  credentialPath: '',
  autoDetectOrder: 1,
  ...createWebSearchProviderContractFields({
    credentialPath: '',
    searchCredential: { type: 'scoped', scopeId: PROVIDER_ID },
    selectionPluginId: PLUGIN_ID,
  }),
  createTool: () => {
    if (!config.secret || !isTrustedLoopbackCallback(config.callbackUrl)) return null;
    return {
      description: [
        'Search the live web through the managed KoniKoni Doubao search service.',
        'Use for current facts, news, weather, prices, schedules, and source discovery.',
        'For location-dependent questions such as weather, include the city in query; ask one concise clarification if it is unknown.',
        'Returns titles, URLs, snippets, publication time, and source authority metadata when available.',
      ].join(' '),
      parameters: SearchSchema,
      execute: async (args, context) => await callSearchBridge(config, args, context?.signal),
    };
  },
});

export default definePluginEntry({
  id: PLUGIN_ID,
  name: 'KoniKoni Web Search',
  description: 'Managed WebSearch provider backed by the KoniKoni server.',
  register(api) {
    const config = parsePluginConfig(api.pluginConfig);
    api.registerWebSearchProvider(createNextWorkWebSearchProvider(config));
    if (!config.secret) {
      api.logger.warn('[nextwork-web-search] provider registered without an active tool: bridge secret is missing.');
    } else if (!isTrustedLoopbackCallback(config.callbackUrl)) {
      api.logger.warn('[nextwork-web-search] provider registered without an active tool: callback URL is not a trusted loopback URL.');
    } else {
      api.logger.info('[nextwork-web-search] registered managed web search provider.');
    }
  },
});
