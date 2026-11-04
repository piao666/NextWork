import { afterEach, describe, expect, test, vi } from 'vitest';

import { tianwenNextWorkConnect } from './tianwenAuthClient';

describe('tianwenAuthClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('surfaces a nested service error message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { message: 'invalid user-center token' },
    }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    })));

    await expect(tianwenNextWorkConnect('token', 'https://kb.example/api/v1'))
      .rejects.toThrow('连接天问失败: invalid user-center token');
  });
});
