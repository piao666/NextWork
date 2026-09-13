import { describe, expect, test, vi } from 'vitest';

/**
 * directCoworkClassify's pure parts, locked by the Step 0 measurement
 * findings (docs/复杂度路由/问题统计与处置台账.md):
 * - thinking text rides the content channel and the JSON may be duplicated →
 *   brace-balanced extraction of the FIRST complete object;
 * - invalid enums / missing fields / truncated streams → null, never a throw.
 *
 * The network path itself is exercised live by scripts/perf/cr-step0-probe.cjs;
 * here we stub net.fetch with recorded SSE payloads shaped like real model
 * output (thinking + JSON, duplicate JSON, reasoning channel split, timeouts).
 */
const fetchMock = vi.fn();

vi.mock('electron', () => ({
  net: { fetch: (...args: unknown[]) => fetchMock(...args) },
}));

import { classifyDirectComplexity } from './directCoworkClassify';

type FetchCall = { url: string; init: RequestInit };

function sseResponse(frames: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(new TextEncoder().encode(frame));
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

function chunkEvent(content?: string, reasoning?: string): string {
  const delta: Record<string, string> = {};
  if (content) delta.content = content;
  if (reasoning) delta.reasoning_content = reasoning;
  return `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
}

const DONE = 'data: [DONE]\n\n';

function mockFetch(frames: string[] | ((call: FetchCall) => Response)): FetchCall[] {
  const calls: FetchCall[] = [];
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return typeof frames === 'function' ? frames(call) : sseResponse(frames);
  });
  return calls;
}

const OPTIONS = { prompt: '当前请求文本', port: 47880, model: 'deepseek-v4-flash-0731' };

describe('classifyDirectComplexity 解析', () => {
  test('干净 JSON 直出', async () => {
    mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
    const result = await classifyDirectComplexity(OPTIONS);
    expect(result).toEqual({ category: 'chitchat', complexity: 'simple' });
  });

  test('思考文本 + 尾部单份 JSON（content 混思考）', async () => {
    mockFetch([
      chunkEvent('我们需要判断当前请求。这是闲聊。输出 JSON。'),
      chunkEvent('{"category": "chitchat", "complexity": "simple"}'),
      DONE,
    ]);
    const result = await classifyDirectComplexity(OPTIONS);
    expect(result).toEqual({ category: 'chitchat', complexity: 'simple' });
  });

  test('思考 + JSON 输出两遍（真实踩坑形态）→ 取第一份', async () => {
    mockFetch([
      chunkEvent('分析：代码重构涉及多步。'),
      chunkEvent('{"category": "code:generation", "complexity": "complex"}'),
      chunkEvent('{"category": "code:generation", "complexity": "complex"}'),
      DONE,
    ]);
    const result = await classifyDirectComplexity(OPTIONS);
    expect(result).toEqual({ category: 'code:generation', complexity: 'complex' });
  });

  test('reasoning_content 通道里的 JSON（部分模型分离思考）', async () => {
    mockFetch([
      chunkEvent(undefined, '思考过程……'),
      chunkEvent(undefined, '{"category": "qa:knowledge", "complexity": "medium"}'),
      DONE,
    ]);
    const result = await classifyDirectComplexity(OPTIONS);
    expect(result).toEqual({ category: 'qa:knowledge', complexity: 'medium' });
  });

  test('JSON 值字符串里含花括号（转义）', async () => {
    mockFetch([
      chunkEvent('{"category": "qa:knowledge", "complexity": "medium"}'),
      DONE,
    ]);
    const result = await classifyDirectComplexity(OPTIONS);
    expect(result?.complexity).toBe('medium');
  });

  test('流截断（思考写满未输出 JSON）→ null', async () => {
    mockFetch([chunkEvent('我们需要判断当前请求。这段思考还没有写出结果就')]);
    const result = await classifyDirectComplexity(OPTIONS);
    expect(result).toBeNull();
  });

  test('非法枚举 → null', async () => {
    mockFetch([chunkEvent('{"category": "chitchat", "complexity": "trivial"}'), DONE]);
    const result = await classifyDirectComplexity(OPTIONS);
    expect(result).toBeNull();
  });

  test('category 缺失 → null', async () => {
    mockFetch([chunkEvent('{"complexity": "simple"}'), DONE]);
    const result = await classifyDirectComplexity(OPTIONS);
    expect(result).toBeNull();
  });

  test('HTTP 非 200 → null 不抛', async () => {
    mockFetch(() => new Response('proxy error', { status: 502 }));
    const result = await classifyDirectComplexity(OPTIONS);
    expect(result).toBeNull();
  });

  test('读到完整 JSON 即 abort（不等 [DONE]，尾部重复输出被丢弃）', async () => {
    const calls = mockFetch([
      chunkEvent('{"category": "chitchat", "complexity": "simple"}'),
      chunkEvent('{"category": "chitchat", "complexity": "simple"}'),
    ]);
    const result = await classifyDirectComplexity(OPTIONS);
    expect(result?.complexity).toBe('simple');
    expect(calls.length).toBe(1);
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('classifyDirectComplexity 输入构造', () => {
  test('历史 user 提问拼接进当前请求（标注式）', async () => {
    const calls = mockFetch([chunkEvent('{"category": "qa:knowledge", "complexity": "medium"}'), DONE]);
    await classifyDirectComplexity({
      ...OPTIONS,
      historyUserMessages: ['我们缓存层想换成分布式缓存', 'redis 和 memcached 怎么选'],
    });
    const body = JSON.parse(String(calls[0].init.body)) as { messages: Array<{ role: string; content: string }> };
    const user = body.messages.find((m) => m.role === 'user')!;
    expect(user.content).toContain('仅供理解上下文');
    expect(user.content).toContain('1. 我们缓存层想换成分布式缓存');
    expect(user.content).toContain('当前请求：当前请求文本');
  });

  test('历史只取最近 2 条', async () => {
    const calls = mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
    await classifyDirectComplexity({
      ...OPTIONS,
      historyUserMessages: ['一', '二', '三', '四'],
    });
    const body = JSON.parse(String(calls[0].init.body)) as { messages: Array<{ content: string }> };
    const user = body.messages.find((m) => m.role === 'user')!;
    expect(user.content).toContain('三');
    expect(user.content).toContain('四');
    expect(user.content).not.toContain('一、');
    expect(user.content).not.toContain('1. 一');
  });

  test('空历史不拼标注段', async () => {
    const calls = mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
    await classifyDirectComplexity({ ...OPTIONS, historyUserMessages: [] });
    const body = JSON.parse(String(calls[0].init.body)) as { messages: Array<{ content: string }> };
    const user = body.messages.find((m) => m.role === 'user')!;
    expect(user.content).toBe(OPTIONS.prompt);
  });

  test('超时竞速：窗口一到期就断流返回 null', async () => {
    // 永不结束的流：只有一帧思考，无 [DONE]。
    mockFetch([chunkEvent('思考中……')]);
    const result = await classifyDirectComplexity({ ...OPTIONS, timeoutMs: 50 });
    expect(result).toBeNull();
  });
});
