import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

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

import {
  buildSkillContextHint,
  classifyDirectComplexity,
  classifyDirectComplexityRace,
  resolveClassifyExtraBody,
} from './directCoworkClassify';
import { resolveNextAutoFailoverModel } from './coworkAutoFailover';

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

describe('classifyDirectComplexityRace 多路并发（0914 领导评审#2；1027 起三腿）', () => {
  const PRIMARY = 'deepseek-v4-flash-0731';
  const FALLBACK = 'ic-model';
  // 第二保底键（1027 佳彤要求「一个不够」）：后端各维护一套映射，
  // 一个键被退役或它指向的模型整片挂掉时，另一个还能顶。
  const FALLBACK_BK = 'ic-model-bk';

  beforeEach(() => {
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
  });

  afterEach(() => {
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
  });

  /** 按 body.model 分流各腿 mock。 */
  function mockLegs(byModel: Record<string, string[]>): FetchCall[] {
    const calls: FetchCall[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const call = { url: String(url), init: init ?? {} };
      calls.push(call);
      const model = (JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model ?? '';
      return sseResponse(byModel[model] ?? []);
    });
    return calls;
  }

  test('主路有效即赢（三路并发都发请求）', async () => {
    const calls = mockLegs({
      [PRIMARY]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
      [FALLBACK]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
      [FALLBACK_BK]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
    });
    const race = await classifyDirectComplexityRace({ ...OPTIONS });
    expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(race.model).toBe(OPTIONS.model);
    expect(calls.length).toBe(3);
  });

  test('主路 null 备路有效 → 备路赢（429/慢尾兜底）', async () => {
    mockLegs({
      [PRIMARY]: [chunkEvent('主路思考未出结果')],  // 截断 → null
      [FALLBACK]: [chunkEvent('{"category": "code:debugging", "complexity": "complex"}'), DONE],
      [FALLBACK_BK]: [chunkEvent('截断')],
    });
    const race = await classifyDirectComplexityRace({ ...OPTIONS });
    expect(race.classification).toEqual({ category: 'code:debugging', complexity: 'complex' });
    expect(race.model).toBe(FALLBACK);
  });

  test('第一备路 null、第二备路有效 → 第二备路赢（两把保底互相顶）', async () => {
    mockLegs({
      [PRIMARY]: [chunkEvent('截断')],
      [FALLBACK]: [chunkEvent('截断')],
      [FALLBACK_BK]: [chunkEvent('{"category": "code:debugging", "complexity": "complex"}'), DONE],
    });
    const race = await classifyDirectComplexityRace({ ...OPTIONS });
    expect(race.classification).toEqual({ category: 'code:debugging', complexity: 'complex' });
    expect(race.model).toBe(FALLBACK_BK);
  });

  test('三路全 null → classification null、model 空', async () => {
    mockLegs({
      [PRIMARY]: [chunkEvent('截断')],
      [FALLBACK]: [chunkEvent('截断')],
      [FALLBACK_BK]: [chunkEvent('截断')],
    });
    const race = await classifyDirectComplexityRace({ ...OPTIONS });
    expect(race.classification).toBeNull();
    expect(race.model).toBe('');
  });

  test('备路禁用（env 空串）→ 单路行为（两把保底一起摘掉）', async () => {
    process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL = '';
    try {
      const calls = mockLegs({
        [PRIMARY]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
        [FALLBACK]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
        [FALLBACK_BK]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
      });
      const race = await classifyDirectComplexityRace({ ...OPTIONS });
      expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
      expect(calls.length).toBe(1);
    } finally {
      delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
    }
  });

  test('第二备路 env 置空 → 只摘第二把，第一把照跑', async () => {
    process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK = '';
    try {
      const calls = mockLegs({
        [PRIMARY]: [chunkEvent('截断')],
        [FALLBACK]: [chunkEvent('{"category": "code:debugging", "complexity": "complex"}'), DONE],
        [FALLBACK_BK]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
      });
      const race = await classifyDirectComplexityRace({ ...OPTIONS });
      expect(race.classification).toEqual({ category: 'code:debugging', complexity: 'complex' });
      expect(race.model).toBe(FALLBACK);
      expect(calls.length).toBe(2);
    } finally {
      delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
    }
  });

  test('主路与第一备路同模型 → 去重（主路 + 第二备路两腿）', async () => {
    const calls = mockLegs({
      [PRIMARY]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
      [FALLBACK]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
      [FALLBACK_BK]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
    });
    const race = await classifyDirectComplexityRace({ ...OPTIONS, model: FALLBACK });
    expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(calls.length).toBe(2);
  });
});

describe('classifyDirectComplexityRace 候选链化（0917 领导跟进：分类器腿不写死）', () => {
  const PRIMARY = 'deepseek-v4-flash-0731';
  const FALLBACK = 'ic-model';
  const FALLBACK_BK = 'ic-model-bk';
  // 多腿全 null 后的补跑候选 = default 链上第一个不在三条腿里的模型，由
  // classifyDirectComplexityRace 经 resolveNextAutoFailoverModel(tier:'default')
  // 选出。⚠️ 不要自己重算这个候选，两种写法都踩过：
  //   - 写死名字：0917 写死 qwen3.6-flash，0921 链按综合分重排后链头成了
  //     MiniMax-M2.5，静默变红一次；
  //   - 自己拼 find 表达式：2026-10-13 加了 AUTO_FAILOVER_UNFIT_MODELS
  //     （MiniMax-M2.5，能力证伪）过滤后，实现跳过链头改挑 qwen3.6-flash，
  //     这里却还算出 MiniMax-M2.5 —— mock 按请求体的 model 取响应，键对不上
  //     就返回空数组、解析成 null，两条用例再次静默变红（2026-10-19 定位）。
  // 直接问实现要，链与过滤怎么变都不会再漂。triedModels 必须列全三条腿 ——
  // 少写一把保底，算出来的候选就会是实际已经跑过的那个。
  const CHAIN_NEXT = resolveNextAutoFailoverModel({
    tier: 'default',
    triedModels: [PRIMARY, FALLBACK, FALLBACK_BK],
    availableModelIds: null,
  }) ?? '';
  const TRUNCATED = [chunkEvent('截断')]; // 无 [DONE] 无 JSON → null
  const VALID = [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE];

  beforeEach(() => {
    delete process.env.COWORK_AUTO_FAILOVER;
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
  });

  afterEach(() => {
    delete process.env.COWORK_AUTO_FAILOVER;
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
  });

  function mockByModel(byModel: Record<string, string[]>): FetchCall[] {
    const calls: FetchCall[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const call = { url: String(url), init: init ?? {} };
      calls.push(call);
      const model = (JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model ?? '';
      return sseResponse(byModel[model] ?? []);
    });
    return calls;
  }

  test('预检：主路不在目录 → 换链上活候选跑（死名字不发包）', async () => {
    const calls = mockByModel({
      [PRIMARY]: VALID, // 死主路：若仍发包会赢，用于证伪
      [CHAIN_NEXT]: VALID,
      [FALLBACK]: TRUNCATED,
      [FALLBACK_BK]: TRUNCATED,
    });
    const race = await classifyDirectComplexityRace({
      ...OPTIONS,
      availableModelIds: new Set([CHAIN_NEXT, FALLBACK]),
    });
    expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(race.model).toBe(CHAIN_NEXT);
    const sentModels = calls.map(c => (JSON.parse(String(c.init.body)) as { model?: string }).model);
    expect(sentModels).not.toContain(PRIMARY);
    expect(sentModels).toContain(CHAIN_NEXT);
    expect(calls.length).toBe(3);
  });

  test('预检豁免：两把保底键不在目录也照发（映射键本就不进平台清单）', async () => {
    // 1027 实测：网关 `ic-model` → HTTP 200（映射到 qwen3.5-flash），
    // 平台清单里却没有这个 id。若照旧预检，活腿会被静默换成链上候选，
    // 键等于白改 —— 所以备路腿一律不过预检。
    const calls = mockByModel({
      [PRIMARY]: TRUNCATED,
      [FALLBACK]: TRUNCATED,
      [FALLBACK_BK]: VALID,
    });
    const race = await classifyDirectComplexityRace({
      ...OPTIONS,
      availableModelIds: new Set([PRIMARY]), // 只有主路在清单里
    });
    expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(race.model).toBe(FALLBACK_BK);
    const sentModels = calls.map(c => (JSON.parse(String(c.init.body)) as { model?: string }).model);
    expect(sentModels).toContain(FALLBACK);
    expect(sentModels).toContain(FALLBACK_BK);
    expect(calls.length).toBe(3);
  });

  test('空 Set 当无快照：三腿照旧（瞬态拉取态不清腿）', async () => {
    const calls = mockByModel({
      [PRIMARY]: VALID,
      [FALLBACK]: VALID,
      [FALLBACK_BK]: VALID,
    });
    const race = await classifyDirectComplexityRace({
      ...OPTIONS,
      availableModelIds: new Set<string>(),
    });
    expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(calls.length).toBe(3);
  });

  test('全 null → 链上下一个候选补跑一轮（model 记它）', async () => {
    const calls = mockByModel({
      [PRIMARY]: TRUNCATED,
      [FALLBACK]: TRUNCATED,
      [FALLBACK_BK]: TRUNCATED,
      [CHAIN_NEXT]: VALID,
    });
    const race = await classifyDirectComplexityRace({ ...OPTIONS });
    expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(race.model).toBe(CHAIN_NEXT);
    expect(calls.length).toBe(4); // 三腿 + 一次补跑，不多不少
  });

  test('补跑也 null → 维持全 null（不再拉链上第二个）', async () => {
    const calls = mockByModel({
      [PRIMARY]: TRUNCATED,
      [FALLBACK]: TRUNCATED,
      [FALLBACK_BK]: TRUNCATED,
      [CHAIN_NEXT]: TRUNCATED,
    });
    const race = await classifyDirectComplexityRace({ ...OPTIONS });
    expect(race.classification).toBeNull();
    expect(race.model).toBe('');
    expect(calls.length).toBe(4);
  });

  test('COWORK_AUTO_FAILOVER=0 → 全 null 不补跑（事故回退与主对话同闸）', async () => {
    process.env.COWORK_AUTO_FAILOVER = '0';
    try {
      const calls = mockByModel({
        [PRIMARY]: TRUNCATED,
        [FALLBACK]: TRUNCATED,
        [FALLBACK_BK]: TRUNCATED,
        [CHAIN_NEXT]: VALID, // 若补跑会赢，用于证伪
      });
      const race = await classifyDirectComplexityRace({ ...OPTIONS });
      expect(race.classification).toBeNull();
      expect(calls.length).toBe(3);
    } finally {
      delete process.env.COWORK_AUTO_FAILOVER;
    }
  });

  test('主路下架且链上无活候选 → 两条备路键照跑（不再直接全 null）', async () => {
    const calls = mockByModel({
      [PRIMARY]: VALID, // 死主路：若仍发包会赢，用于证伪
      [FALLBACK]: VALID,
      [FALLBACK_BK]: TRUNCATED,
    });
    const race = await classifyDirectComplexityRace({
      ...OPTIONS,
      availableModelIds: new Set(['some-unrelated-model']),
    });
    expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(race.model).toBe(FALLBACK);
    const sentModels = calls.map(c => (JSON.parse(String(c.init.body)) as { model?: string }).model);
    expect(sentModels).not.toContain(PRIMARY);
    expect(calls.length).toBe(2);
  });
});

describe('resolveClassifyExtraBody（思考关闭实验钩子 §十#3）', () => {
  test('空 env → 空对象', () => {
    delete process.env.COWORK_DIRECT_CLASSIFY_EXTRA_BODY;
    expect(resolveClassifyExtraBody()).toEqual({});
  });

  test('合法 JSON → 注入', () => {
    process.env.COWORK_DIRECT_CLASSIFY_EXTRA_BODY = '{"enable_thinking":false}';
    try {
      expect(resolveClassifyExtraBody()).toEqual({ enable_thinking: false });
    } finally {
      delete process.env.COWORK_DIRECT_CLASSIFY_EXTRA_BODY;
    }
  });

  test('坏 JSON → 静默空对象（实验开关绝不弄死分类器）', () => {
    process.env.COWORK_DIRECT_CLASSIFY_EXTRA_BODY = '{oops';
    try {
      expect(resolveClassifyExtraBody()).toEqual({});
    } finally {
      delete process.env.COWORK_DIRECT_CLASSIFY_EXTRA_BODY;
    }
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

describe('skillContextHint 注入（0917 领导决策：技能/数字员工由分类器判定）', () => {
  test('带技能环境提示 → user message 首块为【会话环境】', async () => {
    const calls = mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
    await classifyDirectComplexity({
      ...OPTIONS,
      historyUserMessages: ['之前的问题'],
      skillContextHint: '本会话挂载了 技能：docx、ppt；数字员工：张三',
    });
    const body = JSON.parse(String(calls[0].init.body)) as { messages: Array<{ role: string; content: string }> };
    const user = body.messages.find((m) => m.role === 'user')!;
    // 环境块在最前，历史与当前请求保持原有顺序。
    expect(user.content.indexOf('【会话环境】本会话挂载了')).toBeGreaterThanOrEqual(0);
    expect(user.content.indexOf('【会话环境】')).toBeLessThan(user.content.indexOf('仅供理解上下文'));
    expect(user.content.indexOf('仅供理解上下文')).toBeLessThan(user.content.indexOf('当前请求：'));
    expect(user.content).toContain('当前请求：当前请求文本');
  });

  test('无 hint → user message 无环境块（普通会话提示词不变）', async () => {
    const calls = mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
    await classifyDirectComplexity({ ...OPTIONS, historyUserMessages: [] });
    const body = JSON.parse(String(calls[0].init.body)) as { messages: Array<{ content: string }> };
    const user = body.messages.find((m) => m.role === 'user')!;
    expect(user.content).not.toContain('【会话环境】');
    expect(user.content).toBe(OPTIONS.prompt);
  });

  test('空白 hint 视为无（不产生空环境块）', async () => {
    const calls = mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
    await classifyDirectComplexity({ ...OPTIONS, skillContextHint: '   ' });
    const body = JSON.parse(String(calls[0].init.body)) as { messages: Array<{ content: string }> };
    const user = body.messages.find((m) => m.role === 'user')!;
    expect(user.content).not.toContain('【会话环境】');
  });
});

describe('classifyDirectComplexity 技能索引（Phase 2 只读期 2026-10-02）', () => {
  const INDEX = [
    { id: 'docx', name: 'Word 文档生成', description: '生成 .docx 文档' },
    { id: 'ppt', name: 'PPT 生成', description: '生成演示文稿' },
  ];

  test('传了索引 → user message 追加【可用技能】块（id：名称 — 简介）', async () => {
    const calls = mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple", "skillId": null}'), DONE]);
    await classifyDirectComplexity({ ...OPTIONS, skillIndex: INDEX });
    const body = JSON.parse(String(calls[0].init.body)) as { messages: Array<{ role: string; content: string }> };
    const user = body.messages.find((m) => m.role === 'user')!;
    expect(user.content).toContain('【可用技能】');
    expect(user.content).toContain('- docx：Word 文档生成 — 生成 .docx 文档');
    expect(user.content).toContain('- ppt：PPT 生成 — 生成演示文稿');
    // 索引块在最后：判定对象（当前请求）仍在它前面。
    expect(user.content.indexOf('当前请求：')).toBeLessThan(user.content.indexOf('【可用技能】'));
  });

  test('命中索引的 id → 原样保留（category/complexity 不受影响）', async () => {
    mockFetch([
      chunkEvent('{"category": "writing:draft", "complexity": "complex", "skillId": "ppt"}'),
      DONE,
    ]);
    const result = await classifyDirectComplexity({ ...OPTIONS, skillIndex: INDEX });
    expect(result).toEqual({ category: 'writing:draft', complexity: 'complex', skillId: 'ppt' });
  });

  test('越界 id（幻觉/拼错）→ skillId 记 null，不污染下发', async () => {
    mockFetch([
      chunkEvent('{"category": "writing:draft", "complexity": "complex", "skillId": "powerpoint-maker"}'),
      DONE,
    ]);
    const result = await classifyDirectComplexity({ ...OPTIONS, skillIndex: INDEX });
    expect(result).toEqual({ category: 'writing:draft', complexity: 'complex', skillId: null });
  });

  test('没传索引 → 返回值不含 skillId 键（既有整对象断言的成立条件）', async () => {
    mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
    const result = await classifyDirectComplexity({ ...OPTIONS });
    expect(result).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(result).not.toHaveProperty('skillId');
  });
});

describe('classifyDirectComplexity 插件索引（Phase 4 只读期 2026-10-03）', () => {
  const PLUGINS = [
    { id: 'user-mail', description: '收发邮件' },
    { id: 'calendar', description: '日程管理' },
    { id: 'no-desc-plugin' },
    { id: 'extra-plugin', description: '额外插件' },
  ];

  test('传了索引 → user message 追加【可用插件】块（id — 描述）', async () => {
    const calls = mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple", "pluginIds": []}'), DONE]);
    await classifyDirectComplexity({ ...OPTIONS, pluginIndex: PLUGINS });
    const body = JSON.parse(String(calls[0].init.body)) as { messages: Array<{ role: string; content: string }> };
    const user = body.messages.find((m) => m.role === 'user')!;
    expect(user.content).toContain('【可用插件】');
    expect(user.content).toContain('- user-mail — 收发邮件');
    // 无描述条目只剩 id，不留空壳破折号。
    expect(user.content).toContain('- no-desc-plugin');
    expect(user.content).not.toContain('- no-desc-plugin —');
    // 插件块在判定对象之后（索引块一律放最后）。
    expect(user.content.indexOf('当前请求：')).toBeLessThan(user.content.indexOf('【可用插件】'));
  });

  test('命中索引的 id → 原样保留（数组，按模型给的顺序）', async () => {
    mockFetch([
      chunkEvent('{"category": "chitchat", "complexity": "simple", "pluginIds": ["user-mail", "calendar"]}'),
      DONE,
    ]);
    const result = await classifyDirectComplexity({ ...OPTIONS, pluginIndex: PLUGINS });
    expect(result).toEqual({
      category: 'chitchat',
      complexity: 'simple',
      pluginIds: ['user-mail', 'calendar'],
    });
  });

  test('越界剔除 + 去重 + 超过 3 个截断到 3', async () => {
    mockFetch([
      chunkEvent(
        '{"category":"chitchat","complexity":"simple",'
        + '"pluginIds":["ghost","user-mail","user-mail","calendar","no-desc-plugin","extra-plugin"]}',
      ),
      DONE,
    ]);
    const result = await classifyDirectComplexity({ ...OPTIONS, pluginIndex: PLUGINS });
    // ghost 越界被剔除、user-mail 重复只留一个、四个命中截到 3。
    expect(result?.pluginIds).toEqual(['user-mail', 'calendar', 'no-desc-plugin']);
  });

  test('没选到（[] / 非数组）→ 空数组，不含幻觉 id', async () => {
    mockFetch([
      chunkEvent('{"category": "chitchat", "complexity": "simple", "pluginIds": "user-mail"}'),
      DONE,
    ]);
    const result = await classifyDirectComplexity({ ...OPTIONS, pluginIndex: PLUGINS });
    expect(result).toEqual({ category: 'chitchat', complexity: 'simple', pluginIds: [] });
  });

  test('没传索引 → 返回值不含 pluginIds 键（既有整对象断言的成立条件）', async () => {
    mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
    const result = await classifyDirectComplexity({ ...OPTIONS });
    expect(result).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(result).not.toHaveProperty('pluginIds');
  });
});

describe('buildSkillContextHint 拼装', () => {
  test('消息技能 + agent 固有技能去重合并', () => {
    const hint = buildSkillContextHint({
      skillIds: ['docx', 'ppt'],
      agentSkillIds: ['ppt', 'web-search'],
      kitIds: ['marketing-kit'],
      agentName: '张三',
    });
    expect(hint).toBe('本会话挂载了 技能：docx、ppt、web-search、marketing-kit；数字员工：张三');
  });

  test('只挂技能无数字员工 → 无数字员工段', () => {
    const hint = buildSkillContextHint({ skillIds: ['docx'], agentName: undefined });
    expect(hint).toBe('本会话挂载了 技能：docx');
  });

  test('agent 名字单独出现（无技能）也成段', () => {
    const hint = buildSkillContextHint({ agentName: '客服小助手' });
    expect(hint).toBe('本会话挂载了 数字员工：客服小助手');
  });

  test('全空 → 空串（不进 prompt）', () => {
    expect(buildSkillContextHint({})).toBe('');
    expect(buildSkillContextHint({ skillIds: [], kitIds: [], agentSkillIds: [], agentName: '' })).toBe('');
  });
});
