import { describe, expect, test, vi } from 'vitest';

import {
  type ChatCompletionRequest,
  computeRetryDelayMs,
  parseRetryAfter,
  postChatCompletion,
} from './modelRequest';

const request: ChatCompletionRequest = {
  url: 'http://model.local/v1/chat/completions',
  headers: { 'Content-Type': 'application/json' },
  body: '{}',
  logTag: '[test]',
};

const okResponse = (body = 'done'): Response => new Response(body, { status: 200 });
const parseOk = (rawText: string): { kind: 'ok'; value: string } => ({ kind: 'ok', value: rawText });

describe('parseRetryAfter', () => {
  test('parses seconds and HTTP dates, rejects junk, never goes negative', () => {
    expect(parseRetryAfter('2', 0)).toBe(2_000);
    expect(parseRetryAfter('0', 0)).toBe(0);
    expect(parseRetryAfter(new Date(5_000).toUTCString(), 2_000)).toBe(3_000);
    expect(parseRetryAfter('soon', 0)).toBeUndefined();
    expect(parseRetryAfter(null, 0)).toBeUndefined();
    // 过去的时间点 → 0，不退避为负。
    expect(parseRetryAfter(new Date(1_000).toUTCString(), 5_000)).toBe(0);
  });
});

describe('computeRetryDelayMs', () => {
  test('grows exponentially with jitter and caps at maxDelayMs', () => {
    const random = () => 0.5;
    expect(computeRetryDelayMs(1, { baseDelayMs: 500, maxDelayMs: 5_000, random })).toBe(750);
    expect(computeRetryDelayMs(2, { baseDelayMs: 500, maxDelayMs: 5_000, random })).toBe(1_250);
    expect(computeRetryDelayMs(10, { baseDelayMs: 500, maxDelayMs: 5_000, random })).toBe(5_000);
  });

  test('prefers a server Retry-After (still capped)', () => {
    const random = () => 0;
    expect(computeRetryDelayMs(1, { baseDelayMs: 500, maxDelayMs: 5_000, random, retryAfterMs: 3_000 })).toBe(3_000);
    expect(computeRetryDelayMs(1, { baseDelayMs: 500, maxDelayMs: 5_000, random, retryAfterMs: 9_000 })).toBe(5_000);
  });
});

describe('postChatCompletion', () => {
  test('returns the parsed value on the first successful response without sleeping', async () => {
    const fetchFn = vi.fn(async () => okResponse());
    const sleep = vi.fn(async () => {});
    const value = await postChatCompletion(request, { fetchFn, timeoutMs: 1_000, maxAttempts: 2, sleep }, parseOk);
    expect(value).toBe('done');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  test('retries a 429 with backoff and succeeds on a later attempt', async () => {
    let call = 0;
    const fetchFn = vi.fn(async () => {
      call += 1;
      return call === 1 ? new Response('rate limited', { status: 429 }) : okResponse('second');
    });
    const delays: number[] = [];
    const sleep = vi.fn(async (ms: number) => {
      delays.push(ms);
    });
    const value = await postChatCompletion(
      request,
      { fetchFn, timeoutMs: 1_000, maxAttempts: 3, sleep, random: () => 0, baseDelayMs: 100 },
      parseOk,
    );
    expect(value).toBe('second');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([100]);
  });

  test('honors the Retry-After header on 429', async () => {
    let call = 0;
    const fetchFn = vi.fn(async () => {
      call += 1;
      return call === 1
        ? new Response('slow down', { status: 429, headers: { 'Retry-After': '2' } })
        : okResponse();
    });
    const delays: number[] = [];
    const sleep = async (ms: number): Promise<void> => {
      delays.push(ms);
    };
    await postChatCompletion(request, { fetchFn, timeoutMs: 1_000, maxAttempts: 2, sleep }, parseOk);
    expect(delays).toEqual([2_000]);
  });

  test('retries 5xx and timeouts, but gives up immediately on other 4xx', async () => {
    const serverFetch = vi.fn(async () => new Response('boom', { status: 503 }));
    await expect(
      postChatCompletion(request, { fetchFn: serverFetch, timeoutMs: 1_000, maxAttempts: 2, sleep: async () => {} }, parseOk),
    ).resolves.toBeNull();
    expect(serverFetch).toHaveBeenCalledTimes(2);

    const throwFetch = vi.fn(async () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    });
    await expect(
      postChatCompletion(request, { fetchFn: throwFetch, timeoutMs: 1_000, maxAttempts: 2, sleep: async () => {} }, parseOk),
    ).resolves.toBeNull();
    expect(throwFetch).toHaveBeenCalledTimes(2);

    const badRequest = vi.fn(async () => new Response('bad', { status: 400 }));
    await expect(
      postChatCompletion(request, { fetchFn: badRequest, timeoutMs: 1_000, maxAttempts: 3, sleep: async () => {} }, parseOk),
    ).resolves.toBeNull();
    // 非可重试的 4xx：只请求一次。
    expect(badRequest).toHaveBeenCalledTimes(1);
  });

  test('parse "retry" continues and parse "fatal" stops', async () => {
    const fetchFn = vi.fn(async () => okResponse());
    let attempts = 0;
    const value = await postChatCompletion(
      request,
      { fetchFn, timeoutMs: 1_000, maxAttempts: 3, sleep: async () => {} },
      () => {
        attempts += 1;
        return attempts === 1 ? { kind: 'retry' } : { kind: 'ok', value: 'y' };
      },
    );
    expect(value).toBe('y');
    expect(fetchFn).toHaveBeenCalledTimes(2);

    const fatalFetch = vi.fn(async () => okResponse());
    await expect(
      postChatCompletion(request, { fetchFn: fatalFetch, timeoutMs: 1_000, maxAttempts: 3, sleep: async () => {} }, () => ({ kind: 'fatal' })),
    ).resolves.toBeNull();
    expect(fatalFetch).toHaveBeenCalledTimes(1);
  });

  test('returns null once the attempt budget is exhausted', async () => {
    const fetchFn = vi.fn(async () => new Response('wait', { status: 500 }));
    await expect(
      postChatCompletion(request, { fetchFn, timeoutMs: 1_000, maxAttempts: 2, sleep: async () => {} }, parseOk),
    ).resolves.toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});
