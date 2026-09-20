import { describe, expect, test, vi } from 'vitest';

import type { CommandReceipt } from '../../../shared/commandDispatcher/constants';
import { reportCommandReceipt } from './receipt';

const okResponse = () => new Response(JSON.stringify({ success: true }), { status: 200 });

const buildReceipt = (): CommandReceipt => ({
  dispatchId: 'cmd-1',
  action: 'REMEDIATION_SCRIPT',
  success: true,
});

const buildDeps = (fetchImpl: (url: string, init: RequestInit) => Promise<Response>) => ({
  fetchImpl,
  getCommandReportUrl: () => 'https://example.test/api/command/report',
});

describe('reportCommandReceipt', () => {
  test('posts the receipt once when the first attempt succeeds', async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    const receipt = buildReceipt();

    const result = await reportCommandReceipt(receipt, buildDeps(fetchImpl));

    expect(result).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://example.test/api/command/report');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(receipt);
  });

  test('retries on failure and succeeds on a later attempt', async () => {
    const fetchImpl = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(okResponse());

    const result = await reportCommandReceipt(buildReceipt(), buildDeps(fetchImpl));

    expect(result).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test('gives up after four attempts total (initial + 3 retries)', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network down');
    });

    const result = await reportCommandReceipt(buildReceipt(), buildDeps(fetchImpl));

    expect(result).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  test('treats non-2xx responses as failures and retries', async () => {
    const fetchImpl = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(new Response('boom', { status: 500 }))
      .mockResolvedValueOnce(new Response('bad request', { status: 400 }))
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
      .mockResolvedValueOnce(new Response('gone', { status: 410 }));

    const result = await reportCommandReceipt(buildReceipt(), buildDeps(fetchImpl));

    expect(result).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});
