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

describe('McpBridgeServer memory write bridge', () => {
  testIfLoopback('authenticates and forwards MEMORY.md writes to the injected handler', async () => {
    const secret = 'memory-write-test-secret';
    const server = new McpBridgeServer(secret);
    const received: Array<{ text: string }> = [];

    try {
      await server.start();
      server.onMemoryWrite(async request => {
        received.push(request);
        return {
          success: true,
          written: true,
          duplicate: false,
          entry: { id: 'abc123', text: request.text },
        };
      });

      const unauthorized = await fetch(server.memoryWriteCallbackUrl!, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '部署脚本放在 scripts 目录下。' }),
      });
      expect(unauthorized.status).toBe(401);

      const response = await fetch(server.memoryWriteCallbackUrl!, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-mcp-bridge-secret': secret,
        },
        body: JSON.stringify({ text: '部署脚本放在 scripts 目录下。' }),
      });
      expect(response.ok).toBe(true);
      await expect(response.json()).resolves.toEqual({
        success: true,
        written: true,
        duplicate: false,
        entry: { id: 'abc123', text: '部署脚本放在 scripts 目录下。' },
      });
      // 首尾空白必须由桥接层裁掉，否则指纹和去重会被无关空格影响。
      expect(received).toEqual([{ text: '部署脚本放在 scripts 目录下。' }]);
    } finally {
      await server.stop();
    }
  });

  testIfLoopback('rejects an empty text with 400 without invoking the handler', async () => {
    const secret = 'memory-write-test-secret';
    const server = new McpBridgeServer(secret);
    let called = false;

    try {
      await server.start();
      server.onMemoryWrite(async () => {
        called = true;
        return { success: true, written: true };
      });

      const response = await fetch(server.memoryWriteCallbackUrl!, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-mcp-bridge-secret': secret,
        },
        // 只有空白：trim 后为空，必须在桥接层挡掉——落到 addMemoryEntry 会抛
        //「Memory text is required」，错误信息对模型没有指导意义。
        body: JSON.stringify({ text: '   ' }),
      });

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        success: false,
        error: 'memory text is required',
      });
      expect(called).toBe(false);
    } finally {
      await server.stop();
    }
  });

  testIfLoopback('returns 503 while the memory write handler is unavailable', async () => {
    const secret = 'memory-write-test-secret';
    const server = new McpBridgeServer(secret);

    try {
      await server.start();
      const response = await fetch(server.memoryWriteCallbackUrl!, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-mcp-bridge-secret': secret,
        },
        body: JSON.stringify({ text: '这是一条足够长的独立事实，用来验证未就绪分支。' }),
      });

      // 503 而不是 200+success:false：插件侧据 status 判断「服务未就绪」，
      // 200 会让一次未落盘的写入看起来像成功。
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({
        success: false,
        error: 'memory write service is not ready',
      });
    } finally {
      await server.stop();
    }
  });

  testIfLoopback('passes duplicate and conflict outcomes through unchanged', async () => {
    const secret = 'memory-write-test-secret';
    const server = new McpBridgeServer(secret);

    try {
      await server.start();

      // ① 命中去重：success=true + duplicate=true。这不是失败，模型要看到
      //   「已存在」而不是「写入失败去重试」。
      server.onMemoryWrite(async () => ({
        success: true,
        written: false,
        duplicate: true,
        matchScore: 0.9753,
        entry: { id: 'dup-id', text: '已有的一条记忆。' },
      }));
      const duplicate = await fetch(server.memoryWriteCallbackUrl!, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-mcp-bridge-secret': secret },
        body: JSON.stringify({ text: '已有的一条记忆。' }),
      });
      expect(duplicate.status).toBe(200);
      await expect(duplicate.json()).resolves.toEqual({
        success: true,
        written: false,
        duplicate: true,
        matchScore: 0.9753,
        entry: { id: 'dup-id', text: '已有的一条记忆。' },
      });

      // ② 并发冲突：success=false + conflict=true，HTTP 500。渲染层/模型
      //   据此走「请重试」而不是「数据损坏」。
      server.onMemoryWrite(async () => ({
        success: false,
        conflict: true,
        error: 'Memory file changed while writing',
      }));
      const conflict = await fetch(server.memoryWriteCallbackUrl!, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-mcp-bridge-secret': secret },
        body: JSON.stringify({ text: '并发写入时被别的写入方改动的条目。' }),
      });
      expect(conflict.status).toBe(500);
      await expect(conflict.json()).resolves.toEqual({
        success: false,
        conflict: true,
        error: 'Memory file changed while writing',
      });
    } finally {
      await server.stop();
    }
  });

  testIfLoopback('returns 500 with the thrown message when the handler rejects', async () => {
    const secret = 'memory-write-test-secret';
    const server = new McpBridgeServer(secret);

    try {
      await server.start();
      server.onMemoryWrite(async () => {
        throw new Error('disk full');
      });

      const response = await fetch(server.memoryWriteCallbackUrl!, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-mcp-bridge-secret': secret },
        body: JSON.stringify({ text: '触发 handler 抛错的一条记忆。' }),
      });

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toEqual({ success: false, error: 'disk full' });
    } finally {
      await server.stop();
    }
  });
});
