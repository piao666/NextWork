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

import { resolveNextAutoFailoverModel } from './coworkAutoFailover';
import {
  buildSkillContextHint,
  classifyDirectComplexity,
  classifyDirectComplexityRace,
  resolveClassifyExtraBody,
} from './directCoworkClassify';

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

  // 2026-11-05 v3 B2：category 从「非空字符串」收紧为十类白名单（与 prompt /
  // CATEGORY_DIMENSION 同源）。键外值与 complexity 非法值同路 → null。
  test('B2：category 在十类白名单之外 → null', async () => {
    mockFetch([chunkEvent('{"category": "misc:unknown", "complexity": "simple"}'), DONE]);
    const result = await classifyDirectComplexity(OPTIONS);
    expect(result).toBeNull();
  });

  test('B2：category 带首尾空白 → trim 后对表照常通过', async () => {
    mockFetch([chunkEvent('{"category": " chitchat ", "complexity": "simple"}'), DONE]);
    const result = await classifyDirectComplexity(OPTIONS);
    expect(result).toEqual({ category: 'chitchat', complexity: 'simple' });
  });

  // 2026-11-05 v3 F4：SSE 分帧兼容 CRLF。本地网关实测发 `\n\n`（125 轮全跑通），
  // 这是鲁棒性加固 —— 只会过 `\n\n` 的旧实现里 CRLF 流的全部帧积到流结束才吐。
  test('F4：CRLF 分帧（\\r\\n\\r\\n 边界）→ 帧照常逐个解析', async () => {
    const crlfStream = `data: ${JSON.stringify({ choices: [{ delta: { content: '思考。' } }] })}\r\n\r\n`
      + `data: ${JSON.stringify({ choices: [{ delta: { content: '{"category": "chitchat", "complexity": "simple"}' } }] })}\r\n\r\n`
      + 'data: [DONE]\r\n\r\n';
    const calls = mockFetch([crlfStream]);
    const result = await classifyDirectComplexity(OPTIONS);
    expect(result).toEqual({ category: 'chitchat', complexity: 'simple' });
    // 早停语义在 CRLF 流上同样生效：见 JSON 即 abort，不等流尾。
    expect((calls[0].init.signal as AbortSignal).aborted).toBe(true);
  });
});

describe('classifyDirectComplexityRace 多路并发（0914 #2；1104 起恒两腿映射键）', () => {
  const FALLBACK = 'ic-model';
  // 第二保底键（1027 佳彤要求「一个不够」）：后端各维护一套映射，
  // 一个键被退役或它指向的模型整片挂掉时，另一个还能顶。
  const FALLBACK_BK = 'ic-model-bk';
  // 1104 修复①：resolveClassifyModel() 的兜底换成第一把映射键（不写死具体
  // 模型），主腿名与 FALLBACK 同键 —— 模拟真实调用方传的 model。
  const RACE_OPTIONS = { ...OPTIONS, model: FALLBACK };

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

  test('主腿名与第一备腿同键 → 去重后竞速恒两腿（无形态开关）', async () => {
    const calls = mockLegs({
      [FALLBACK]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
      [FALLBACK_BK]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
    });
    const race = await classifyDirectComplexityRace({ ...RACE_OPTIONS });
    expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
    const sentModels = calls.map(c => (JSON.parse(String(c.init.body)) as { model?: string }).model);
    expect(sentModels).toContain(FALLBACK);
    expect(sentModels).toContain(FALLBACK_BK);
    expect(calls.length).toBe(2);
    expect(race.legCount).toBe(2);
    expect(race.bodyBytes).toBeGreaterThan(0);
  });

  test('第一备路 null、第二备路有效 → 第二备路赢（两把保底互相顶）', async () => {
    mockLegs({
      [FALLBACK]: [chunkEvent('截断')],
      [FALLBACK_BK]: [chunkEvent('{"category": "code:debugging", "complexity": "complex"}'), DONE],
    });
    const race = await classifyDirectComplexityRace({ ...RACE_OPTIONS });
    expect(race.classification).toEqual({ category: 'code:debugging', complexity: 'complex' });
    expect(race.model).toBe(FALLBACK_BK);
  });

  test('两腿全 null → classification null、model 空', async () => {
    mockLegs({
      [FALLBACK]: [chunkEvent('截断')],
      [FALLBACK_BK]: [chunkEvent('截断')],
    });
    const race = await classifyDirectComplexityRace({ ...RACE_OPTIONS });
    expect(race.classification).toBeNull();
    expect(race.model).toBe('');
  });

  test('备路禁用（env 空串）→ 单腿竞速（只发主腿名）', async () => {
    // 1104 修复①后主腿名=映射键：空串禁备路 = 只发一把键（不再是旧语义的
    // 「零腿早退」，主腿名永远在场）。
    process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL = '';
    try {
      const calls = mockLegs({
        [FALLBACK]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
        [FALLBACK_BK]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
      });
      const race = await classifyDirectComplexityRace({ ...RACE_OPTIONS });
      expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
      expect(race.model).toBe(FALLBACK);
      expect(calls.length).toBe(1);
    } finally {
      delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
    }
  });

  test('第二备路 env 置空 → 只摘第二把，第一把照跑（一腿竞速）', async () => {
    process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK = '';
    try {
      const calls = mockLegs({
        [FALLBACK]: [chunkEvent('{"category": "code:debugging", "complexity": "complex"}'), DONE],
        [FALLBACK_BK]: [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE],
      });
      const race = await classifyDirectComplexityRace({ ...RACE_OPTIONS });
      expect(race.classification).toEqual({ category: 'code:debugging', complexity: 'complex' });
      expect(race.model).toBe(FALLBACK);
      expect(calls.length).toBe(1);
    } finally {
      delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
    }
  });

  test('修复②：胜者出、败腿即停（败腿请求信号被跨腿 abort）', async () => {
    // 胜腿立刻给出合法 JSON；败腿的流永远挂着、窗口放到 10s —— 若没有跨腿
    // 取消，败腿信号只可能被自己的 10s 窗口翻转，断言立刻失败（不用等）。
    const calls: FetchCall[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const call = { url: String(url), init: init ?? {} };
      calls.push(call);
      const model = (JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model ?? '';
      if (model === FALLBACK) {
        return sseResponse([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
      }
      return new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200 });
    });
    const race = await classifyDirectComplexityRace({ ...RACE_OPTIONS, timeoutMs: 10_000 });
    expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(race.model).toBe(FALLBACK);
    const loserCall = calls.find(
      c => (JSON.parse(String(c.init.body)) as { model?: string }).model === FALLBACK_BK,
    );
    expect(loserCall).toBeDefined();
    expect((loserCall!.init.signal as AbortSignal | undefined)?.aborted).toBe(true);
  });
});

describe('classifyDirectComplexityRace F2/F3（2026-11-05 v3 第一批落地）', () => {
  const FALLBACK = 'ic-model';
  const FALLBACK_BK = 'ic-model-bk';
  const RACE_OPTIONS = { ...OPTIONS, model: FALLBACK };
  const PLUGINS = [
    { id: 'user-mail', description: '收发邮件' },
    { id: 'calendar', description: '日程管理' },
  ];

  beforeEach(() => {
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
  });

  afterEach(() => {
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
  });

  /** 延迟给帧的流：完整腿「慢半拍」到达，验证先到的半坏腿不当胜者。 */
  function delayedSse(frames: string[], delayMs: number): Response {
    return new Response(new ReadableStream<Uint8Array>({
      async start(controller) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
        for (const frame of frames) {
          controller.enqueue(new TextEncoder().encode(frame));
        }
        controller.close();
      },
    }), { status: 200 });
  }

  /** 永不结束、只在 signal abort 时报错的流：模拟父级取消要掐断的在途腿。 */
  function hangingSse(signal: AbortSignal | undefined): Response {
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        const onAbort = (): void => controller.error(new Error('parent aborted'));
        if (signal) {
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }
      },
    }), { status: 200 });
  }

  test('F2：plugin 半坏腿先到 → 不当胜者，等完整腿（plugin 决策不被锁死成空）', async () => {
    // 半坏腿（FALLBACK）：档位/类别合法、pluginIds 非数组 → toClassification
    // 归一 [] 仍非 null，但 isClassificationPluginValid 判 false —— 先 settle
    // 也不许赢。完整腿（FALLBACK_BK）慢 30ms 才到，给出带合法 pluginIds 的判决。
    const calls: FetchCall[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const call = { url: String(url), init: init ?? {} };
      calls.push(call);
      const model = (JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model ?? '';
      if (model === FALLBACK) {
        return sseResponse([
          chunkEvent('{"category": "chitchat", "complexity": "simple", "pluginIds": "user-mail"}'),
          DONE,
        ]);
      }
      return delayedSse([
        chunkEvent('{"category": "qa:knowledge", "complexity": "medium", "pluginIds": ["user-mail"]}'),
        DONE,
      ], 30);
    });
    const race = await classifyDirectComplexityRace({ ...RACE_OPTIONS, pluginIndex: PLUGINS });
    // 完整腿赢：若没有 F2 检查，快的半坏腿会把 plugin 决策锁死成 []。
    expect(race.model).toBe(FALLBACK_BK);
    expect(race.classification).toEqual({
      category: 'qa:knowledge',
      complexity: 'medium',
      pluginIds: ['user-mail'],
    });
    expect(calls.length).toBe(2);
  });

  test('F2：全部腿都半坏 → 维持旧行为（非 null 判决返回，pluginIds 归一 []）', async () => {
    const calls: FetchCall[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const call = { url: String(url), init: init ?? {} };
      calls.push(call);
      const model = (JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model ?? '';
      if (model === FALLBACK) {
        return sseResponse([
          chunkEvent('{"category": "chitchat", "complexity": "simple", "pluginIds": "user-mail"}'),
          DONE,
        ]);
      }
      return sseResponse([
        chunkEvent('{"category": "qa:knowledge", "complexity": "medium", "pluginIds": null}'),
        DONE,
      ]);
    });
    const race = await classifyDirectComplexityRace({ ...RACE_OPTIONS, pluginIndex: PLUGINS });
    // 没有完整腿：第一条非 null 判决胜（旧行为保留），F2 观测字段 pluginIssue
    // 跟着它进台账（我方 B5 口径：半坏腿胜出时**不归一 pluginIds**，而是留下
    // pluginIssue='invalid-type' 痕迹——消费端对缺省 pluginIds 与 [] 同效，
    // 都不下发 pluginFilter；合并自 feat/11-30 的断言按此口径改写）。
    expect(race.classification).not.toBeNull();
    expect(race.classification?.pluginIssue).toBeTruthy();
    expect(race.classification?.pluginIds).toBeUndefined();
    // 只跑竞速两腿，不因此触发链补（半坏不是失败）。
    expect(calls.length).toBe(2);
  });

  test('F3：父级 abortSignal 取消 → 全腿信号翻转 + 全 null 且禁链补', async () => {
    // 旧实现把父级信号用腿内信号**覆盖**（`{...options, abortSignal: controllers
    // [i].signal}`），父级取消传播不到任何腿；且全 null 后链补还会烧第三条。
    const parent = new AbortController();
    const calls: FetchCall[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const call = { url: String(url), init: init ?? {} };
      calls.push(call);
      return hangingSse(init?.signal as AbortSignal | undefined);
    });
    const racePromise = classifyDirectComplexityRace({
      ...RACE_OPTIONS,
      timeoutMs: 10_000, // 挂流腿只能被父级取消掐断（自己的 10s 窗口是失败信号）
      abortSignal: parent.signal,
    });
    // 等两腿都发出再取消（发出前取消测不到「传播」，只能测早退）。
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(calls.length).toBe(2);
    parent.abort();
    // 旧实现下父级 abort 不翻转任何腿信号 → 两条断言立刻红，不用等 10s。
    await new Promise(resolve => setTimeout(resolve, 50));
    for (const call of calls) {
      expect((call.init.signal as AbortSignal).aborted).toBe(true);
    }
    const race = await racePromise;
    expect(race.classification).toBeNull();
    expect(race.model).toBe('');
    // 全 null 也不链补（用户停了整轮，补跑是烧钱噪声）。
    expect(calls.length).toBe(2);
  });
});

describe('classifyDirectComplexityRace 候选链化（0917 领导跟进：分类器腿不写死）', () => {
  const FALLBACK = 'ic-model';
  const FALLBACK_BK = 'ic-model-bk';
  const RACE_OPTIONS = { ...OPTIONS, model: FALLBACK };
  // 多腿全 null 后的补跑候选 = default 链上第一个不在已跑腿里的模型，由
  // classifyDirectComplexityRace 经 resolveNextAutoFailoverModel(tier:'default')
  // 选出。⚠️ 不要自己重算这个候选，两种写法都踩过：
  //   - 写死名字：0917 写死 qwen3.6-flash，0921 链按综合分重排后链头成了
  //     MiniMax-M2.5，静默变红一次；
  //   - 自己拼 find 表达式：2026-10-13 加了 AUTO_FAILOVER_UNFIT_MODELS
  //     （MiniMax-M2.5，能力证伪）过滤后，实现跳过链头改挑 qwen3.6-flash，
  //     这里却还算出 MiniMax-M2.5 —— mock 按请求体的 model 取响应，键对不上
  //     就返回空数组、解析成 null，两条用例再次静默变红（2026-10-19 定位）。
  // 直接问实现要，链与过滤怎么变都不会再漂。triedModels 必须列全**实际已跑**的
  // 腿 —— 少写一把保底，算出来的候选就会是实际已经跑过的那个。
  // 1104 修复①后主腿名=第一把键：tried 名单就是 [ic-model, ic-model-bk]。
  const CHAIN_NEXT = resolveNextAutoFailoverModel({
    tier: 'default',
    triedModels: [FALLBACK, FALLBACK_BK],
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

  test('映射键不在平台目录也照发（1104 起无预检：目录快照只喂链补）', async () => {
    // 1027 实测：网关 `ic-model` → HTTP 200（映射到 qwen3.5-flash），
    // 平台清单里却没有这个 id。预检会把活腿换成链上候选，键等于白改 ——
    // 1104 修复①随写死主腿一起把预检退役了。
    const calls = mockByModel({
      [FALLBACK]: TRUNCATED,
      [FALLBACK_BK]: VALID,
    });
    const race = await classifyDirectComplexityRace({
      ...RACE_OPTIONS,
      availableModelIds: new Set(['some-unrelated-model']), // 两把键都不在清单里
    });
    expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(race.model).toBe(FALLBACK_BK);
    const sentModels = calls.map(c => (JSON.parse(String(c.init.body)) as { model?: string }).model);
    expect(sentModels).toContain(FALLBACK);
    expect(sentModels).toContain(FALLBACK_BK);
    expect(calls.length).toBe(2);
  });

  test('空 Set 当无快照：两腿照旧（瞬态拉取态不清腿）', async () => {
    const calls = mockByModel({
      [FALLBACK]: VALID,
      [FALLBACK_BK]: VALID,
    });
    const race = await classifyDirectComplexityRace({
      ...RACE_OPTIONS,
      availableModelIds: new Set<string>(),
    });
    expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(calls.length).toBe(2);
  });

  test('两腿全 null → 链上下一个候选补跑一轮（model 记它，legCount +1）', async () => {
    const calls = mockByModel({
      [FALLBACK]: TRUNCATED,
      [FALLBACK_BK]: TRUNCATED,
      [CHAIN_NEXT]: VALID,
    });
    const race = await classifyDirectComplexityRace({ ...RACE_OPTIONS });
    expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(race.model).toBe(CHAIN_NEXT);
    expect(race.legCount).toBe(3); // 两腿 + 一次补跑，不多不少
    expect(calls.length).toBe(3);
  });

  test('补跑也 null → 维持全 null（不再拉链上第二个）', async () => {
    const calls = mockByModel({
      [FALLBACK]: TRUNCATED,
      [FALLBACK_BK]: TRUNCATED,
      [CHAIN_NEXT]: TRUNCATED,
    });
    const race = await classifyDirectComplexityRace({ ...RACE_OPTIONS });
    expect(race.classification).toBeNull();
    expect(race.model).toBe('');
    expect(calls.length).toBe(3);
  });

  test('COWORK_AUTO_FAILOVER=0 → 全 null 不补跑（事故回退与主对话同闸）', async () => {
    process.env.COWORK_AUTO_FAILOVER = '0';
    try {
      const calls = mockByModel({
        [FALLBACK]: TRUNCATED,
        [FALLBACK_BK]: TRUNCATED,
        [CHAIN_NEXT]: VALID, // 若补跑会赢，用于证伪
      });
      const race = await classifyDirectComplexityRace({ ...RACE_OPTIONS });
      expect(race.classification).toBeNull();
      expect(calls.length).toBe(2);
    } finally {
      delete process.env.COWORK_AUTO_FAILOVER;
    }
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

describe('classifyDirectComplexity 技能索引摘除（2026-11-04 修复③：不再下发/不解析 skillId）', () => {
  // 依据《意图路由修复说明.md》§3.5：Phase 2 一致率 81.6% < 90% 未转正，索引与
  // skillId 解析整体删除。本块只留防守断言 —— 证明这条链路真的断了。

  test('防守：模型输出里仍带 skillId 键 → 不解析、不透传', async () => {
    // 旧模型的缓存/习惯性输出可能还在吐 skillId；解析层必须当它不存在。
    mockFetch([
      chunkEvent('{"category": "writing:draft", "complexity": "complex", "skillId": "ppt"}'),
      DONE,
    ]);
    const result = await classifyDirectComplexity({ ...OPTIONS });
    expect(result).toEqual({ category: 'writing:draft', complexity: 'complex' });
    expect(result).not.toHaveProperty('skillId');
  });

  test('防守：skillId 为 null 的旧格式输出 → 同样不产生键', async () => {
    mockFetch([
      chunkEvent('{"category": "writing:draft", "complexity": "complex", "skillId": null}'),
      DONE,
    ]);
    const result = await classifyDirectComplexity({ ...OPTIONS });
    expect(result).toEqual({ category: 'writing:draft', complexity: 'complex' });
    expect(result).not.toHaveProperty('skillId');
  });

  test('user message 不出现【可用技能】块（索引块已摘）', async () => {
    const calls = mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
    await classifyDirectComplexity({ ...OPTIONS });
    const body = JSON.parse(String(calls[0].init.body)) as { messages: Array<{ content: string }> };
    const user = body.messages.find((m) => m.role === 'user')!;
    expect(user.content).not.toContain('【可用技能】');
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

  test('模型明确返回 [] → 合法空，带 pluginIds:[] 且无 pluginIssue', async () => {
    mockFetch([
      chunkEvent('{"category": "chitchat", "complexity": "simple", "pluginIds": []}'),
      DONE,
    ]);
    const result = await classifyDirectComplexity({ ...OPTIONS, pluginIndex: PLUGINS });
    expect(result).toEqual({ category: 'chitchat', complexity: 'simple', pluginIds: [] });
  });

  test.each([
    ['缺键', '{"category": "chitchat", "complexity": "simple"}', 'missing'],
    ['字符串', '{"category": "chitchat", "complexity": "simple", "pluginIds": "user-mail"}', 'invalid-type'],
    ['null', '{"category": "chitchat", "complexity": "simple", "pluginIds": null}', 'invalid-type'],
    ['含非字符串元素', '{"category": "chitchat", "complexity": "simple", "pluginIds": ["user-mail", 3]}', 'invalid-type'],
    ['全是索引外 id', '{"category": "chitchat", "complexity": "simple", "pluginIds": ["ghost", "Calendar"]}', 'invalid-id'],
  ])('F2 插件字段异常（%s）→ 不带 pluginIds，标 %s，category/complexity 保留', async (_name, json, issue) => {
    mockFetch([chunkEvent(json), DONE]);
    const result = await classifyDirectComplexity({ ...OPTIONS, pluginIndex: PLUGINS });
    expect(result).toEqual({ category: 'chitchat', complexity: 'simple', pluginIssue: issue });
    expect(result).not.toHaveProperty('pluginIds');
  });

  test('F2 部分命中（ghost + user-mail）→ 剔除越界保留命中，不算异常', async () => {
    mockFetch([
      chunkEvent('{"category": "chitchat", "complexity": "simple", "pluginIds": ["ghost", "user-mail"]}'),
      DONE,
    ]);
    const result = await classifyDirectComplexity({ ...OPTIONS, pluginIndex: PLUGINS });
    expect(result).toEqual({ category: 'chitchat', complexity: 'simple', pluginIds: ['user-mail'] });
  });

  test('没传索引 → 缺 pluginIds 不算异常（无 pluginIssue）', async () => {
    mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
    const result = await classifyDirectComplexity({ ...OPTIONS });
    expect(result).not.toHaveProperty('pluginIssue');
  });

  test('没传索引 → 返回值不含 pluginIds 键（既有整对象断言的成立条件）', async () => {
    mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
    const result = await classifyDirectComplexity({ ...OPTIONS });
    expect(result).toEqual({ category: 'chitchat', complexity: 'simple' });
    expect(result).not.toHaveProperty('pluginIds');
  });
});

describe('classifyDirectComplexity B2 类别白名单', () => {
  test.each([
    ['十类以外', '{"category": "writing:report", "complexity": "medium"}'],
    ['B1 已废的伪类别', '{"category": "inherited:strong", "complexity": "complex"}'],
    ['大小写不符', '{"category": "Chitchat", "complexity": "simple"}'],
    // 「前后空白」用例已按目标分支 B2 trim 加固迁移：见本 describe 前文
    // 「B2：category 带首尾空白 → trim 后对表照常通过」（2026-11-11 合并）。
    ['非字符串', '{"category": 3, "complexity": "simple"}'],
  ])('%s → 整条结果作废（null），复杂度也不采信', async (_name, json) => {
    mockFetch([chunkEvent(json), DONE]);
    expect(await classifyDirectComplexity(OPTIONS)).toBeNull();
  });

  test('竞速：一腿类别非法、另一腿合法 → 合法腿赢', async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      const model = (JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model ?? '';
      const json = model === 'ic-model'
        ? '{"category": "writing:report", "complexity": "complex"}'
        : '{"category": "writing:draft", "complexity": "medium"}';
      return sseResponse([chunkEvent(json), DONE]);
    });
    const race = await classifyDirectComplexityRace({ ...OPTIONS, model: 'ic-model' });
    expect(race.model).toBe('ic-model-bk');
    expect(race.classification).toEqual({ category: 'writing:draft', complexity: 'medium' });
  });
});

describe('classifyDirectComplexityRace F2 严格胜者（插件字段异常的腿让位）', () => {
  const A = 'ic-model';
  const B = 'ic-model-bk';
  const RACE = { ...OPTIONS, model: A, pluginIndex: [{ id: 'user-mail', description: '收发邮件' }] };
  const bad = '{"category": "chitchat", "complexity": "simple", "pluginIds": "user-mail"}';
  const good = '{"category": "chitchat", "complexity": "simple", "pluginIds": ["user-mail"]}';

  beforeEach(() => {
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
  });

  function mockByModel(byModel: Record<string, string>): void {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      const model = (JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model ?? '';
      return sseResponse([chunkEvent(byModel[model] ?? ''), DONE]);
    });
  }

  test('一腿插件字段损坏、另一腿完整 → 完整的腿赢', async () => {
    mockByModel({ [A]: bad, [B]: good });
    const race = await classifyDirectComplexityRace(RACE);
    expect(race.model).toBe(B);
    expect(race.classification).toEqual({ category: 'chitchat', complexity: 'simple', pluginIds: ['user-mail'] });
  });

  test('两腿都损坏 → 降级胜出：保留 category/complexity，带 pluginIssue 不带 pluginIds', async () => {
    mockByModel({ [A]: bad, [B]: bad });
    const race = await classifyDirectComplexityRace(RACE);
    expect(race.classification).toEqual({
      category: 'chitchat',
      complexity: 'simple',
      pluginIssue: 'invalid-type',
    });
    expect(race.classification).not.toHaveProperty('pluginIds');
  });

  test('一腿损坏、另一腿 null → 取损坏腿的降级结论（不丢 L2 档位）', async () => {
    mockByModel({ [A]: bad, [B]: '截断' });
    const race = await classifyDirectComplexityRace(RACE);
    expect(race.classification?.pluginIssue).toBe('invalid-type');
    expect(race.classification?.complexity).toBe('simple');
  });
});

describe('classifyDirectComplexity F4 framing (CRLF / split chunks / no closing blank line)', () => {
  const JSON_TEXT = '{"category": "chitchat", "complexity": "simple"}';
  const FRAME = `data: ${JSON.stringify({ choices: [{ delta: { content: JSON_TEXT } }] })}`;
  const EXPECTED = { category: 'chitchat', complexity: 'simple' };

  function chunked(text: string, step: number): string[] {
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += step) chunks.push(text.slice(i, i + step));
    return chunks;
  }

  test('CRLF frame separators parse (previously never split -> null)', async () => {
    mockFetch([`${FRAME}\r\n\r\ndata: [DONE]\r\n\r\n`]);
    expect(await classifyDirectComplexity(OPTIONS)).toEqual(EXPECTED);
  });

  test('CRLF split at every chunk size: same result', async () => {
    const text = `${FRAME}\r\n\r\ndata: [DONE]\r\n\r\n`;
    for (const step of [1, 2, 3, 7, 13]) {
      mockFetch(chunked(text, step));
      expect(await classifyDirectComplexity(OPTIONS)).toEqual(EXPECTED);
    }
  });

  test('last frame without closing blank line, stream ends: flushed and parsed', async () => {
    mockFetch([FRAME]);
    expect(await classifyDirectComplexity(OPTIONS)).toEqual(EXPECTED);
  });
});

describe('classifyDirectComplexityRace F3 父级取消贯通', () => {
  const A = 'ic-model';
  const B = 'ic-model-bk';
  const RACE = { ...OPTIONS, model: A, timeoutMs: 10_000 };
  const CHAIN_NEXT = resolveNextAutoFailoverModel({
    tier: 'default',
    triedModels: [A, B],
    availableModelIds: null,
  }) ?? '';

  beforeEach(() => {
    delete process.env.COWORK_AUTO_FAILOVER;
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
    delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
  });

  /** 永远挂起的 fetch：只有信号 abort 才会 reject，模拟真实网络对 abort 的响应。 */
  function mockHangingFetch(): FetchCall[] {
    const calls: FetchCall[] = [];
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) return;
        if (signal.aborted) reject(new Error('aborted'));
        else signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    });
    return calls;
  }

  /** 腿窗口是 10s：贯通失效时只会"慢慢超时"而不是失败，所以必须断言在窗口内立即返回。 */
  async function settlesPromptly<T>(promise: Promise<T>): Promise<T> {
    const HUNG = Symbol('hung');
    const outcome = await Promise.race([
      promise,
      new Promise<typeof HUNG>(resolve => setTimeout(() => resolve(HUNG), 1000)),
    ]);
    expect(outcome).not.toBe(HUNG);
    return outcome as T;
  }

  const sentModels = (calls: FetchCall[]): Array<string | undefined> =>
    calls.map(c => (JSON.parse(String(c.init.body)) as { model?: string }).model);

  test('竞速中途父级取消 → 每一腿被 abort、立即返回 null、不开链补', async () => {
    const calls = mockHangingFetch();
    const parent = new AbortController();
    const racing = classifyDirectComplexityRace({ ...RACE, abortSignal: parent.signal });
    await vi.waitFor(() => expect(calls.length).toBe(2));
    parent.abort();
    const race = await settlesPromptly(racing);
    expect(race.classification).toBeNull();
    expect(race.model).toBe('');
    for (const call of calls) {
      expect((call.init.signal as AbortSignal).aborted).toBe(true);
    }
    expect(sentModels(calls)).not.toContain(CHAIN_NEXT);
    expect(calls.length).toBe(2);
  });

  test('父级在调用前已取消 → 腿信号起手即 abort、不开链补', async () => {
    const calls = mockHangingFetch();
    const parent = new AbortController();
    parent.abort();
    const race = await settlesPromptly(
      classifyDirectComplexityRace({ ...RACE, abortSignal: parent.signal }),
    );
    expect(race.classification).toBeNull();
    expect(sentModels(calls)).not.toContain(CHAIN_NEXT);
    for (const call of calls) {
      expect((call.init.signal as AbortSignal).aborted).toBe(true);
    }
  });

  test('对照：父级未取消、两腿全 null → 链补照常补跑', async () => {
    const calls: FetchCall[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      const model = (JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model ?? '';
      return sseResponse(model === CHAIN_NEXT
        ? [chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]
        : [chunkEvent('截断')]);
    });
    const parent = new AbortController();
    const race = await classifyDirectComplexityRace({ ...RACE, abortSignal: parent.signal });
    expect(race.model).toBe(CHAIN_NEXT);
    expect(race.legCount).toBe(3);
  });

  test('竞速结束后父级监听被拆除（胜出路径）', async () => {
    mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
    const parent = new AbortController();
    const add = vi.spyOn(parent.signal, 'addEventListener');
    const remove = vi.spyOn(parent.signal, 'removeEventListener');
    const race = await classifyDirectComplexityRace({ ...RACE, abortSignal: parent.signal });
    expect(race.classification).not.toBeNull();
    const added = add.mock.calls.filter(c => c[0] === 'abort');
    const removed = remove.mock.calls.filter(c => c[0] === 'abort');
    expect(added.length).toBeGreaterThan(0);
    for (const [, listener] of added) {
      expect(removed.some(([, l]) => l === listener)).toBe(true);
    }
  });

  test('竞速结束后父级监听被拆除（全灭路径）', async () => {
    mockFetch([chunkEvent('截断')]);
    process.env.COWORK_AUTO_FAILOVER = '0';
    const parent = new AbortController();
    const add = vi.spyOn(parent.signal, 'addEventListener');
    const remove = vi.spyOn(parent.signal, 'removeEventListener');
    const race = await classifyDirectComplexityRace({ ...RACE, abortSignal: parent.signal });
    expect(race.classification).toBeNull();
    const added = add.mock.calls.filter(c => c[0] === 'abort');
    const removed = remove.mock.calls.filter(c => c[0] === 'abort');
    expect(added.length).toBeGreaterThan(0);
    for (const [, listener] of added) {
      expect(removed.some(([, l]) => l === listener)).toBe(true);
    }
  });

  test('单腿 classifyDirectComplexity 结束后父级监听被拆除', async () => {
    mockFetch([chunkEvent('{"category": "chitchat", "complexity": "simple"}'), DONE]);
    const parent = new AbortController();
    const add = vi.spyOn(parent.signal, 'addEventListener');
    const remove = vi.spyOn(parent.signal, 'removeEventListener');
    const result = await classifyDirectComplexity({ ...OPTIONS, abortSignal: parent.signal });
    expect(result).not.toBeNull();
    const added = add.mock.calls.filter(c => c[0] === 'abort');
    expect(added.length).toBe(1);
    expect(remove.mock.calls.some(c => c[0] === 'abort' && c[1] === added[0][1])).toBe(true);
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
