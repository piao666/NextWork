import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * B2/B5：l2Status 失败原因。单腿（classifyDirectComplexityOutcome）与竞速汇总
 * （classifyDirectComplexityRace.failure）。net.fetch 用 SSE 文本替身。
 */
const fetchMock = vi.fn();

vi.mock('electron', () => ({
  net: { fetch: (...args: unknown[]) => fetchMock(...args) },
}));

import { classifyDirectComplexityOutcome, classifyDirectComplexityRace } from './directCoworkClassify';
import { pickL2Failure } from './directCoworkClassifyContract';

function sse(frames: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

function chunk(content: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
}

const DONE = 'data: [DONE]\n\n';
const GOOD = '{"category": "chitchat", "complexity": "simple"}';
const OPTIONS = { prompt: 'hi', port: 47880, model: 'ic-model' };

function hangingUntilAborted(): void {
  fetchMock.mockImplementation((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) return;
    if (signal.aborted) reject(new Error('aborted'));
    else signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
}

beforeEach(() => {
  fetchMock.mockReset();
  process.env.COWORK_AUTO_FAILOVER = '0';
  delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
  delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
});

afterEach(() => {
  delete process.env.COWORK_AUTO_FAILOVER;
});

describe('classifyDirectComplexityOutcome · 单腿失败原因', () => {
  test('有判决 → failure=null', async () => {
    fetchMock.mockImplementation(async () => sse([chunk(GOOD), DONE]));
    expect(await classifyDirectComplexityOutcome(OPTIONS)).toEqual({
      classification: { category: 'chitchat', complexity: 'simple' },
      failure: null,
    });
  });

  test('类别越界 → invalid-category', async () => {
    fetchMock.mockImplementation(async () => sse([chunk('{"category": "something", "complexity": "simple"}'), DONE]));
    expect((await classifyDirectComplexityOutcome(OPTIONS)).failure).toBe('invalid-category');
  });

  test('复杂度越界 → invalid-complexity（先于类别判定）', async () => {
    fetchMock.mockImplementation(async () => sse([chunk('{"category": "something", "complexity": "trivial"}'), DONE]));
    expect((await classifyDirectComplexityOutcome(OPTIONS)).failure).toBe('invalid-complexity');
  });

  test('HTTP 非 200 → transport-error', async () => {
    fetchMock.mockImplementation(async () => new Response('bad', { status: 502 }));
    expect((await classifyDirectComplexityOutcome(OPTIONS)).failure).toBe('transport-error');
  });

  test('网络层抛错 → transport-error', async () => {
    fetchMock.mockImplementation(async () => { throw new Error('ECONNRESET'); });
    expect((await classifyDirectComplexityOutcome(OPTIONS)).failure).toBe('transport-error');
  });

  test('流正常结束但没有 JSON → no-verdict', async () => {
    fetchMock.mockImplementation(async () => sse([chunk('只有思考，没有结果'), DONE]));
    expect((await classifyDirectComplexityOutcome(OPTIONS)).failure).toBe('no-verdict');
  });

  test('窗口耗尽 → timeout', async () => {
    hangingUntilAborted();
    expect((await classifyDirectComplexityOutcome({ ...OPTIONS, timeoutMs: 30 })).failure).toBe('timeout');
  });

  test('父级取消 → cancelled（不是 timeout）', async () => {
    hangingUntilAborted();
    const parent = new AbortController();
    const pending = classifyDirectComplexityOutcome({ ...OPTIONS, timeoutMs: 10_000, abortSignal: parent.signal });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    parent.abort();
    expect((await pending).failure).toBe('cancelled');
  });

  test('父级起手已取消 → cancelled', async () => {
    hangingUntilAborted();
    const parent = new AbortController();
    parent.abort();
    expect((await classifyDirectComplexityOutcome({ ...OPTIONS, abortSignal: parent.signal })).failure).toBe('cancelled');
  });
});

describe('classifyDirectComplexityRace · failure 汇总', () => {
  test('有胜者 → failure=null', async () => {
    fetchMock.mockImplementation(async () => sse([chunk(GOOD), DONE]));
    const race = await classifyDirectComplexityRace(OPTIONS);
    expect(race.classification).not.toBeNull();
    expect(race.failure).toBeNull();
  });

  test('两腿都类别越界 → invalid-category', async () => {
    fetchMock.mockImplementation(async () => sse([chunk('{"category": "x", "complexity": "simple"}'), DONE]));
    const race = await classifyDirectComplexityRace(OPTIONS);
    expect(race.classification).toBeNull();
    expect(race.failure).toBe('invalid-category');
  });

  test('两腿都超时 → timeout', async () => {
    hangingUntilAborted();
    const race = await classifyDirectComplexityRace({ ...OPTIONS, timeoutMs: 30 });
    expect(race.failure).toBe('timeout');
  });

  test('一腿超时、一腿类别越界 → 取信息量更大的 invalid-category', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      const model = (JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model;
      if (model === 'ic-model') return Promise.resolve(sse([chunk('{"category": "x", "complexity": "simple"}'), DONE]));
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    });
    const race = await classifyDirectComplexityRace({ ...OPTIONS, timeoutMs: 40 });
    expect(race.classification).toBeNull();
    expect(race.failure).toBe('invalid-category');
  });

  test('父级取消的竞速 → cancelled', async () => {
    hangingUntilAborted();
    const parent = new AbortController();
    const racing = classifyDirectComplexityRace({ ...OPTIONS, timeoutMs: 10_000, abortSignal: parent.signal });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    parent.abort();
    expect((await racing).failure).toBe('cancelled');
  });

  test('插件字段损坏但 L2 判决有效 → 不算失败（failure=null，带 pluginIssue）', async () => {
    fetchMock.mockImplementation(async () => sse([
      chunk('{"category": "chitchat", "complexity": "simple", "pluginIds": "user-mail"}'),
      DONE,
    ]));
    const race = await classifyDirectComplexityRace({
      ...OPTIONS,
      pluginIndex: [{ id: 'user-mail', description: '收发邮件' }],
    });
    expect(race.failure).toBeNull();
    expect(race.classification?.pluginIssue).toBe('invalid-type');
  });
});

describe('pickL2Failure · 优先级', () => {
  test('取消 > 枚举越界 > 超时 > 传输错误 > 无判决', () => {
    expect(pickL2Failure(['timeout', 'cancelled'])).toBe('cancelled');
    expect(pickL2Failure(['timeout', 'invalid-complexity'])).toBe('invalid-complexity');
    expect(pickL2Failure(['invalid-category', 'invalid-complexity'])).toBe('invalid-category');
    expect(pickL2Failure(['no-verdict', 'timeout'])).toBe('timeout');
    expect(pickL2Failure(['no-verdict', 'transport-error'])).toBe('transport-error');
  });

  test('没有任何原因 → null', () => {
    expect(pickL2Failure([])).toBeNull();
    expect(pickL2Failure([null, undefined])).toBeNull();
  });
});
