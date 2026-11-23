import { describe, expect, test } from 'vitest';

import { canListenOnLoopback } from '../../../tests/loopback';
import { type AskUserRequest, McpBridgeServer } from './mcpBridgeServer';

const canUseLoopback = await canListenOnLoopback();
const testIfLoopback = canUseLoopback ? test : test.skip;

const makeQuestions = (): AskUserRequest['questions'] => [{
  question: 'Continue?',
  options: [
    { label: 'Yes' },
    { label: 'No' },
  ],
}];

describe('McpBridgeServer AskUser session attribution', () => {
  testIfLoopback('passes sessionKey from HTTP AskUser callback requests', async () => {
    const secret = 'test-secret';
    const server = new McpBridgeServer(secret);
    const received: AskUserRequest[] = [];

    try {
      await server.start();
      const url = server.askUserCallbackUrl;
      expect(url).toBeTruthy();

      server.onAskUser(request => {
        received.push(request);
        server.resolveAskUser(request.requestId, { behavior: 'allow' });
      });

      const response = await fetch(url!, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-ask-user-secret': secret,
        },
        body: JSON.stringify({
          sessionKey: 'agent:main:lobsterai:session-a',
          questions: makeQuestions(),
        }),
      });

      expect(response.ok).toBe(true);
      await expect(response.json()).resolves.toEqual({ behavior: 'allow' });
      expect(received).toHaveLength(1);
      expect(received[0].sessionKey).toBe('agent:main:lobsterai:session-a');
    } finally {
      await server.stop();
    }
  });

  test('passes sessionKey from internal AskUser requests', async () => {
    const server = new McpBridgeServer('test-secret');
    const received: AskUserRequest[] = [];

    server.onAskUser(request => {
      received.push(request);
      server.resolveAskUser(request.requestId, { behavior: 'deny' });
    });

    await expect(server.askUserInternal(
      makeQuestions(),
      1_000,
      { sessionKey: 'agent:main:lobsterai:session-b' },
    )).resolves.toEqual({ behavior: 'deny' });

    expect(received).toHaveLength(1);
    expect(received[0].sessionKey).toBe('agent:main:lobsterai:session-b');
  });
});

describe('McpBridgeServer browser bridge', () => {
  test('authenticates and forwards browser tool requests', async () => {
    const secret = 'browser-test-secret';
    const server = new McpBridgeServer(secret);

    try {
      await server.start();
      server.onBrowserTool(async request => ({
        content: [{ type: 'text', text: request.tool }],
        structuredContent: { args: request.args },
      }));

      const unauthorized = await fetch(server.browserCallbackUrl!, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tool: 'list_pages', args: {} }),
      });
      expect(unauthorized.status).toBe(401);

      const response = await fetch(server.browserCallbackUrl!, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-mcp-bridge-secret': secret,
        },
        body: JSON.stringify({ tool: 'navigate_page', args: { pageId: 7 } }),
      });
      expect(response.ok).toBe(true);
      await expect(response.json()).resolves.toEqual({
        content: [{ type: 'text', text: 'navigate_page' }],
        structuredContent: { args: { pageId: 7 } },
      });
    } finally {
      await server.stop();
    }
  });
});

describe('McpBridgeServer dingtalk token callback', () => {
  testIfLoopback('authenticates and returns a fresh access token', async () => {
    const secret = 'dingtalk-test-secret';
    const server = new McpBridgeServer(secret);

    try {
      await server.start();
      const url = server.dingtalkTokenCallbackUrl;
      expect(url).toBe(`http://127.0.0.1:${server.port}/dingtalk/token`);

      // Missing/wrong bridge secret → 401 (same auth wall as other routes).
      const unauthorized = await fetch(url!, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(unauthorized.status).toBe(401);

      server.onDingtalkToken(async () => ({
        accessToken: 'fresh-access-token',
        expiresAt: 1_234_567_890,
        userName: '张三',
        corpName: '测试企业',
        corpId: 'ding123',
      }));

      const response = await fetch(url!, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-mcp-bridge-secret': secret,
        },
        body: '{}',
      });
      expect(response.ok).toBe(true);
      // The gateway .mjs reads the identity fields to label send receipts —
      // assert the full payload round-trips, not just the token.
      await expect(response.json()).resolves.toEqual({
        accessToken: 'fresh-access-token',
        expiresAt: 1_234_567_890,
        userName: '张三',
        corpName: '测试企业',
        corpId: 'ding123',
      });
    } finally {
      await server.stop();
    }
  });

  testIfLoopback('returns 401 when the provider is missing or throws (re-scan required)', async () => {
    const secret = 'dingtalk-test-secret-2';
    const server = new McpBridgeServer(secret);

    try {
      await server.start();
      const url = server.dingtalkTokenCallbackUrl!;

      // No provider registered yet → 401 (auth is dead, not a service outage).
      const unregistered = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-mcp-bridge-secret': secret },
        body: '{}',
      });
      expect(unregistered.status).toBe(401);

      // Provider throwing (refresh token expired) → 401 with detail; the
      // gateway .mjs maps 401 to its 'please re-scan' error message.
      server.onDingtalkToken(async () => {
        throw new Error('DingTalk: refresh token expired, re-login required.');
      });
      const failed = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-mcp-bridge-secret': secret },
        body: '{}',
      });
      expect(failed.status).toBe(401);
      const body = await failed.json();
      expect(body.error).toBe('DingTalk token unavailable');
      expect(body.detail).toContain('refresh token expired');
    } finally {
      await server.stop();
    }
  });
});

describe('McpBridgeServer web search bridge', () => {
  testIfLoopback('authenticates and forwards web search requests', async () => {
    const secret = 'web-search-test-secret';
    const server = new McpBridgeServer(secret);

    try {
      await server.start();
      server.onWebSearch(async request => ({
        success: true,
        provider: 'doubao',
        query: request.query,
        count: request.count,
        results: [],
      }));

      const unauthorized = await fetch(server.webSearchCallbackUrl!, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'Hangzhou weather today' }),
      });
      expect(unauthorized.status).toBe(401);

      const response = await fetch(server.webSearchCallbackUrl!, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-mcp-bridge-secret': secret,
        },
        body: JSON.stringify({
          query: 'Hangzhou weather today',
          count: 3,
          freshness: 'day',
        }),
      });
      expect(response.ok).toBe(true);
      await expect(response.json()).resolves.toEqual({
        success: true,
        provider: 'doubao',
        query: 'Hangzhou weather today',
        count: 3,
        results: [],
      });
    } finally {
      await server.stop();
    }
  });

  testIfLoopback('returns a stable error while the web search handler is unavailable', async () => {
    const secret = 'web-search-test-secret';
    const server = new McpBridgeServer(secret);

    try {
      await server.start();
      const response = await fetch(server.webSearchCallbackUrl!, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-mcp-bridge-secret': secret,
        },
        body: JSON.stringify({ query: 'latest NextWork release' }),
      });

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({
        success: false,
        error: {
          code: 'DOUBAO_UNAVAILABLE',
          message: 'Web search is not ready',
          retryable: true,
        },
      });
    } finally {
      await server.stop();
    }
  });
});

describe('McpBridgeServer widget render bridge', () => {
  const post = (url: string, secret: string | null, body: unknown) => fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(secret ? { 'x-mcp-bridge-secret': secret } : {}),
    },
    body: JSON.stringify(body),
  });

  testIfLoopback('authenticates and forwards render requests to the handler', async () => {
    const secret = 'widget-render-secret';
    const server = new McpBridgeServer(secret);
    try {
      await server.start();
      server.onWidgetRender(async request => ({
        action: 'replace',
        widgetCode: `<svg><title>${request.title}</title></svg>`,
        model: 'm',
      }));
      const payload = { sessionKey: 'agent:main:lobsterai:s1', title: 'T', widgetCode: '说明书' };
      expect((await post(server.widgetRenderCallbackUrl!, null, payload)).status).toBe(401);
      const response = await post(server.widgetRenderCallbackUrl!, secret, payload);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        action: 'replace',
        widgetCode: '<svg><title>T</title></svg>',
        model: 'm',
      });
    } finally {
      await server.stop();
    }
  });

  testIfLoopback('passes through when no handler is registered, rejects malformed bodies', async () => {
    const secret = 'widget-render-secret';
    const server = new McpBridgeServer(secret);
    try {
      await server.start();
      const passthrough = await post(server.widgetRenderCallbackUrl!, secret, { sessionKey: 'k', widgetCode: 'x' });
      await expect(passthrough.json()).resolves.toEqual({ action: 'passthrough' });
      expect((await post(server.widgetRenderCallbackUrl!, secret, { sessionKey: 'k' })).status).toBe(400);
    } finally {
      await server.stop();
    }
  });
});
