import { describe, expect, test, vi } from 'vitest';

import {
  createNextWorkWebSearchHandler,
  NextWorkWebSearchErrorCode,
  normalizeNextWorkWebSearchRequest,
} from './nextWorkWebSearch';

describe('normalizeNextWorkWebSearchRequest', () => {
  test('trims input, clamps count, and keeps supported freshness', () => {
    expect(normalizeNextWorkWebSearchRequest({
      query: '  杭州今天天气  ',
      count: 99,
      language: ' zh-CN ',
      country: ' CN ',
      freshness: 'DAY',
    })).toEqual({
      query: '杭州今天天气',
      count: 10,
      language: 'zh-CN',
      country: 'CN',
      freshness: 'day',
    });
  });

  test('rejects empty and overlong queries', () => {
    expect(() => normalizeNextWorkWebSearchRequest({ query: '   ' })).toThrow(
      NextWorkWebSearchErrorCode.InvalidQuery,
    );
    expect(() => normalizeNextWorkWebSearchRequest({ query: 'a'.repeat(101) })).toThrow(
      NextWorkWebSearchErrorCode.InvalidQuery,
    );
  });

  test('drops unsupported freshness without rejecting the request', () => {
    expect(normalizeNextWorkWebSearchRequest({
      query: 'OpenClaw latest release',
      freshness: 'hour',
    })).toEqual({
      query: 'OpenClaw latest release',
      count: 5,
    });
  });
});

describe('createNextWorkWebSearchHandler', () => {
  test('calls the authenticated NextWork endpoint without exposing credentials', async () => {
    const fetchWithAuth = vi.fn(async () => new Response(JSON.stringify({
      success: true,
      provider: 'doubao',
      results: [],
      requestId: 'req-1',
    }), { status: 200 }));
    const handler = createNextWorkWebSearchHandler({
      fetchWithAuth,
      getBaseUrl: () => 'https://nextclaw.example/',
    });

    await expect(handler({ query: '杭州今天天气', count: 3 })).resolves.toMatchObject({
      success: true,
      provider: 'doubao',
      requestId: 'req-1',
    });
    expect(fetchWithAuth).toHaveBeenCalledWith(
      'https://nextclaw.example/api/web-search',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: '杭州今天天气', count: 3 }),
      }),
    );
  });

  test.each([200, 429])(
    'preserves stable backend business errors transported with HTTP %i',
    async (status) => {
      const handler = createNextWorkWebSearchHandler({
        fetchWithAuth: async () => new Response(JSON.stringify({
          success: false,
          error: {
            code: NextWorkWebSearchErrorCode.RateLimited,
            message: 'rate limited',
            retryable: true,
          },
          requestId: 'req-2',
        }), { status }),
        getBaseUrl: () => 'https://nextclaw.example',
      });

      await expect(handler({ query: 'today AI news' })).resolves.toMatchObject({
        success: false,
        error: { code: NextWorkWebSearchErrorCode.RateLimited, retryable: true },
      });
    },
  );

  test('maps an unstructured gateway status to a stable fallback error', async () => {
    const handler = createNextWorkWebSearchHandler({
      fetchWithAuth: async () => new Response('bad gateway', { status: 502 }),
      getBaseUrl: () => 'https://nextclaw.example',
    });

    await expect(handler({ query: 'today AI news' })).resolves.toEqual({
      success: false,
      error: {
        code: NextWorkWebSearchErrorCode.Unavailable,
        message: 'Web search service is temporarily unavailable',
        retryable: true,
      },
    });
  });

  test('returns SEARCH_TIMEOUT when the local request deadline expires', async () => {
    const handler = createNextWorkWebSearchHandler({
      fetchWithAuth: async (_url, options) => await new Promise<Response>((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
      getBaseUrl: () => 'https://nextclaw.example',
      timeoutMs: 5,
    });

    await expect(handler({ query: 'today AI news' })).resolves.toEqual({
      success: false,
      error: {
        code: NextWorkWebSearchErrorCode.Timeout,
        message: 'Web search request timed out',
        retryable: true,
      },
    });
  });
});
