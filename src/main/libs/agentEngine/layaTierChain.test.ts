import { describe, expect, it, vi } from 'vitest';

import {
  buildL2LayaPayload,
  callL2LayaTierClassification,
  classifyDirectByLayaChain,
  DEFAULT_L2_FALLBACK_BUDGET_MS,
  DEFAULT_L2_LAYA_FALLBACK_MODEL,
  DEFAULT_L2_LAYA_TIMEOUT_MS,
  isL2ShadowRaceEnabled,
  L2_CHAIN_ENV,
  L2_CHAIN_MODES,
  L2_CHAIN_POLICY_VERSION,
  L2_FALLBACK_BUDGET_ENV,
  L2_LAYA_CRITERIA,
  L2_LAYA_CRITERIA_INSTRUCTIONS,
  L2_LAYA_FALLBACK_MODEL_ENV,
  L2_LAYA_TIMEOUT_ENV,
  L2_MIN_LEG_BUDGET_MS,
  L2_SHADOW_RACE_ENV,
  parseL2LayaTierDecision,
  readL2FallbackBudgetMs,
  readL2LayaCallConfig,
  readL2LayaFallbackModel,
  readL2LayaTimeoutMs,
  resolveL2ChainMode,
  runL2FallbackChain,
  shouldAttachHistoryForCoref,
} from './layaTierChain';

const FULL_CONFIG_ENV = {
  COWORK_L2_LAYA_ENDPOINT: 'https://example.test/v1/systemone',
  COWORK_L2_LAYA_MODEL: 'xjyh-jev-test',
  COWORK_L2_LAYA_API_KEY: 'ak-test',
};

const STAGE2_ENV = {
  NEXTWORK_LAYA_ACTIVE_ENDPOINT: 'https://stage2.example/v1/systemone',
  NEXTWORK_LAYA_ACTIVE_MODEL: 'xjyh-jev-1.1',
  NEXTWORK_LAYA_ACTIVE_API_KEY: 'ak-stage2',
};

describe('resolveL2ChainMode · D7 ready 判定', () => {
  it('显式 race → 直接 race（不查 env）', () => {
    expect(resolveL2ChainMode({ [L2_CHAIN_ENV]: 'race' })).toBe('race');
    expect(resolveL2ChainMode({ [L2_CHAIN_ENV]: ' RACE ' })).toBe('race');
    expect(resolveL2ChainMode({ [L2_CHAIN_ENV]: 'race', ...FULL_CONFIG_ENV })).toBe('race');
  });

  it('显式 laya + 完整配置 → laya', () => {
    expect(resolveL2ChainMode({ [L2_CHAIN_ENV]: 'laya', ...FULL_CONFIG_ENV })).toBe('laya');
  });

  it('显式 laya + 缺配置 → 自动回 race（不留隐式单腿窗口）', () => {
    expect(resolveL2ChainMode({ [L2_CHAIN_ENV]: 'laya' })).toBe('race');
    expect(resolveL2ChainMode({ [L2_CHAIN_ENV]: 'laya', COWORK_L2_LAYA_ENDPOINT: 'x' })).toBe('race');
  });

  it('缺省 + 完整配置 → 默认 laya', () => {
    expect(resolveL2ChainMode(FULL_CONFIG_ENV)).toBe('laya');
    expect(resolveL2ChainMode(STAGE2_ENV)).toBe('laya');
  });

  it('缺省 + 缺配置 → race', () => {
    expect(resolveL2ChainMode({})).toBe('race');
  });

  it('缺省 + Stage2 env 三层兜底 → 也视作 ready → laya', () => {
    expect(resolveL2ChainMode(STAGE2_ENV)).toBe('laya');
  });

  it('非法值 → 同缺省', () => {
    expect(resolveL2ChainMode({ [L2_CHAIN_ENV]: 'bogus', ...FULL_CONFIG_ENV })).toBe('laya');
    expect(resolveL2ChainMode({ [L2_CHAIN_ENV]: 'bogus' })).toBe('race');
  });

  it('MODES / ENV / VERSION 常量稳定', () => {
    expect([...L2_CHAIN_MODES]).toEqual(['race', 'laya']);
    expect(L2_CHAIN_ENV).toBe('COWORK_L2_CHAIN');
    expect(L2_CHAIN_POLICY_VERSION).toBe('l2-chain-v1');
  });
});

describe('readL2LayaCallConfig · D6 三层读取', () => {
  it('COWORK_L2_LAYA_* 优先于 Stage2', () => {
    const cfg = readL2LayaCallConfig({ ...FULL_CONFIG_ENV, ...STAGE2_ENV });
    expect(cfg.endpoint).toBe(FULL_CONFIG_ENV.COWORK_L2_LAYA_ENDPOINT);
    expect(cfg.model).toBe(FULL_CONFIG_ENV.COWORK_L2_LAYA_MODEL);
    expect(cfg.apiKey).toBe(FULL_CONFIG_ENV.COWORK_L2_LAYA_API_KEY);
  });

  it('COWORK_L2_LAYA_* 缺省时回 Stage2', () => {
    const cfg = readL2LayaCallConfig(STAGE2_ENV);
    expect(cfg.endpoint).toBe(STAGE2_ENV.NEXTWORK_LAYA_ACTIVE_ENDPOINT);
    expect(cfg.model).toBe(STAGE2_ENV.NEXTWORK_LAYA_ACTIVE_MODEL);
    expect(cfg.apiKey).toBe(STAGE2_ENV.NEXTWORK_LAYA_ACTIVE_API_KEY);
  });

  it('都缺 → 全部 null（not_ready）', () => {
    expect(readL2LayaCallConfig({})).toEqual({ endpoint: null, model: null, apiKey: null });
  });

  it('空字符串视作未配置', () => {
    expect(
      readL2LayaCallConfig({ COWORK_L2_LAYA_ENDPOINT: '   ', COWORK_L2_LAYA_MODEL: '' }),
    ).toEqual({ endpoint: null, model: null, apiKey: null });
  });
});

describe('readL2LayaFallbackModel / TimeoutMs', () => {
  it('fallback model：env 可切，缺省 ic-model', () => {
    expect(readL2LayaFallbackModel({})).toBe(DEFAULT_L2_LAYA_FALLBACK_MODEL);
    expect(readL2LayaFallbackModel({ [L2_LAYA_FALLBACK_MODEL_ENV]: 'ic-model-bk' })).toBe('ic-model-bk');
    expect(readL2LayaFallbackModel({ [L2_LAYA_FALLBACK_MODEL_ENV]: '   ' })).toBe('ic-model');
  });

  it('timeout ms：env 可切，缺省 2000，非法值回缺省', () => {
    expect(readL2LayaTimeoutMs({})).toBe(DEFAULT_L2_LAYA_TIMEOUT_MS);
    expect(readL2LayaTimeoutMs({ [L2_LAYA_TIMEOUT_ENV]: '1500' })).toBe(1500);
    expect(readL2LayaTimeoutMs({ [L2_LAYA_TIMEOUT_ENV]: 'bogus' })).toBe(DEFAULT_L2_LAYA_TIMEOUT_MS);
    expect(readL2LayaTimeoutMs({ [L2_LAYA_TIMEOUT_ENV]: '-100' })).toBe(DEFAULT_L2_LAYA_TIMEOUT_MS);
  });
});

describe('isL2ShadowRaceEnabled', () => {
  it('缺省 / "1" → true', () => {
    expect(isL2ShadowRaceEnabled({})).toBe(true);
    expect(isL2ShadowRaceEnabled({ [L2_SHADOW_RACE_ENV]: '1' })).toBe(true);
  });
  it('"0"/"false" → false', () => {
    expect(isL2ShadowRaceEnabled({ [L2_SHADOW_RACE_ENV]: '0' })).toBe(false);
    expect(isL2ShadowRaceEnabled({ [L2_SHADOW_RACE_ENV]: 'false' })).toBe(false);
    expect(isL2ShadowRaceEnabled({ [L2_SHADOW_RACE_ENV]: 'FALSE' })).toBe(false);
  });
});

describe('buildL2LayaPayload', () => {
  it('state 透传 taskText（P0 前缀由调用方拼）+ 低温 + 三档 criteria', () => {
    const payload = buildL2LayaPayload({ model: 'xjyh-jev-1.1', taskText: '做一个表格' });
    expect(payload.model).toBe('xjyh-jev-1.1');
    // 2026-11-15（P0）：调用方 taskText 已带「任务：」前缀——build 不再重复拼，杜绝
    // 「任务：任务：…」双重前缀（审计 §5.3）。
    expect(payload.state).toBe('做一个表格');
    // 2026-11-15（P2 实测否决）：TypeSafe systemone 网关 400 拒收 temperature 字段，
    // 分类确定性转由网关/模型侧配置承担——payload 不带温度字段（回归断言）。
    const q = payload.questions.complexity_choice as {
      type: string;
      instructions: string;
      criteria: Record<string, string>;
    };
    expect(q.type).toBe('choice');
    expect(q.instructions).toBe(L2_LAYA_CRITERIA_INSTRUCTIONS);
    expect(Object.keys(q.criteria).sort()).toEqual(['complex', 'medium', 'simple']);
    expect(q.criteria).toEqual(L2_LAYA_CRITERIA);
  });
});

describe('shouldAttachHistoryForCoref · 指代/延续信号词门控（P1-3 升级）', () => {
  it('独立新问题不附带历史（判档腿只看本句，杜绝历史污染）', () => {
    expect(shouldAttachHistoryForCoref('北京今天天气如何')).toBe(false);
    expect(shouldAttachHistoryForCoref('你好')).toBe(false);
    expect(shouldAttachHistoryForCoref('帮我写一个 word 转 pdf 的脚本')).toBe(false);
  });

  it('指代/延续信号词命中时附带历史（唯一正当用途：消解指代与任务延续）', () => {
    expect(shouldAttachHistoryForCoref('帮我改一下刚才那段代码')).toBe(true);
    expect(shouldAttachHistoryForCoref('继续上面的任务')).toBe(true);
    expect(shouldAttachHistoryForCoref('它是什么意思')).toBe(true);
    expect(shouldAttachHistoryForCoref('那个价格怎么样')).toBe(true);
    expect(shouldAttachHistoryForCoref('接着再来一个')).toBe(true);
  });
});

describe('parseL2LayaTierDecision · strict 三档白名单', () => {
  // 2026-11-11（D1 修订）：payload 现在同时要 complexity 与 category，parser 缺一即
  // invalid——所以 mock 体必须两个 question 都给。
  const wrap = (
    choice: unknown,
    extras?: Record<string, unknown>,
    category: unknown = 'chitchat',
  ) => ({
    answers: {
      complexity_choice: { choice, ...(extras ?? {}) },
      category_choice: { choice: category },
    },
    usage: { input_tokens: 87 },
    latency_ms: 132,
  });

  it('三档合法 → valid', () => {
    for (const value of ['simple', 'medium', 'complex']) {
      const d = parseL2LayaTierDecision(wrap(value));
      expect(d.status).toBe('valid');
      expect(d.complexity).toBe(value);
      expect(d.inputTokens).toBe(87);
      expect(d.modelLatencyMs).toBe(132);
    }
  });

  it('category 十类 → 逐字透传（动态路由第一环）', () => {
    for (const cat of [
      'qa:knowledge', 'code:generation', 'code:debugging', 'agent:multi_step_planning',
      'writing:draft', 'summary:short', 'translation', 'reasoning:math',
      'reasoning:analysis', 'chitchat',
    ]) {
      const d = parseL2LayaTierDecision(wrap('medium', undefined, cat));
      expect(d.status).toBe('valid');
      expect(d.category).toBe(cat);
    }
  });

  it('category 缺失 / 越界 / 非字符串 → invalid（不塞伪值）', () => {
    // 缺 category_choice
    expect(parseL2LayaTierDecision({
      answers: { complexity_choice: { choice: 'medium' } },
    }).status).toBe('invalid');
    // 越界枚举
    expect(parseL2LayaTierDecision(wrap('medium', undefined, 'code:refactor')).status).toBe('invalid');
    // 类型错误
    expect(parseL2LayaTierDecision(wrap('medium', undefined, 42)).status).toBe('invalid');
    // 空白
    expect(parseL2LayaTierDecision(wrap('medium', undefined, '   ')).status).toBe('invalid');
  });

  it('"reasoning" 容错映射 complex（裁决⑫枚举漂移防御）', () => {
    const d = parseL2LayaTierDecision(wrap('reasoning'));
    expect(d.status).toBe('valid');
    expect(d.complexity).toBe('complex');
  });

  it('大小写 trim 归一', () => {
    // P1 修正（2026-11-10）：与 Stage2 parser 严格相等对齐——大小写必须原样，
    // 不做 toLowerCase 宽容。仅 trim 宽容（兼容网关偶发空格）。'reasoning'
    // 容错保留（裁决⑫）。
    expect(parseL2LayaTierDecision(wrap('  Medium ')).status).toBe('invalid');
    expect(parseL2LayaTierDecision(wrap(' medium ')).complexity).toBe('medium');
    expect(parseL2LayaTierDecision(wrap('Medium')).status).toBe('invalid');
    expect(parseL2LayaTierDecision(wrap('MEDIUM')).status).toBe('invalid');
  });

  it('criteria 外字符串 → invalid', () => {
    expect(parseL2LayaTierDecision(wrap('high')).status).toBe('invalid');
    expect(parseL2LayaTierDecision(wrap('strong')).status).toBe('invalid');
    expect(parseL2LayaTierDecision(wrap('')).status).toBe('invalid');
    expect(parseL2LayaTierDecision(wrap('  ')).status).toBe('invalid');
  });

  it('缺失/类型错误 → invalid 且字段全 null', () => {
    for (const bad of [null, undefined, 42, 'x', [], { answers: null }, { answers: {} }]) {
      const d = parseL2LayaTierDecision(bad);
      expect(d.status).toBe('invalid');
      expect(d.complexity).toBeNull();
      expect(d.confidence).toBeNull();
      expect(d.inputTokens).toBeNull();
    }
  });

  it('confidence/noneProbability 类型守卫', () => {
    const d = parseL2LayaTierDecision({
      answers: { complexity_choice: { choice: 'simple', confidence: 0.92, none_probability: 0.4 }, category_choice: { choice: 'chitchat' } },
    });
    expect(d.confidence).toBe(0.92);
    expect(d.noneProbability).toBe(0.4);

    const d2 = parseL2LayaTierDecision({
      answers: { complexity_choice: { choice: 'simple', confidence: 'high', none_probability: null }, category_choice: { choice: 'chitchat' } },
    });
    expect(d2.confidence).toBeNull();
    expect(d2.noneProbability).toBeNull();
  });
});

describe('callL2LayaTierClassification · transport（fetch 注入）', () => {
  it('配置缺失 → not_ready，不发 fetch', async () => {
    const fetchSpy = vi.fn();
    const d = await callL2LayaTierClassification({
      taskText: 'hi',
      config: { endpoint: null, model: null, apiKey: null },
      timeoutMs: 100,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(d.status).toBe('not_ready');
    expect(d.complexity).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('HTTP 非 2xx → http_error', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ answers: {} }),
    });
    const d = await callL2LayaTierClassification({
      taskText: 'hi',
      config: { endpoint: 'https://x', model: 'm', apiKey: 'k' },
      timeoutMs: 1000,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(d.status).toBe('http_error');
    expect(d.complexity).toBeNull();
    expect(d.errorDetail).toMatch(/503/);
  });

  it('200 + 合法 body → valid', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        answers: {
          complexity_choice: { choice: 'medium', confidence: 0.7 },
          category_choice: { choice: 'writing:draft' },
        },
        usage: { input_tokens: 50 },
        latency_ms: 220,
      }),
    });
    const d = await callL2LayaTierClassification({
      taskText: 'hi',
      config: { endpoint: 'https://x', model: 'm', apiKey: 'k' },
      timeoutMs: 1000,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(d.status).toBe('valid');
    expect(d.complexity).toBe('medium');
    expect(d.confidence).toBe(0.7);
    expect(d.inputTokens).toBe(50);
    expect(d.modelLatencyMs).toBe(220);
  });

  it('fetch 抛 AbortError/TimeoutError → timeout', async () => {
    const err = new Error('timeout');
    err.name = 'TimeoutError';
    const fetchImpl = vi.fn().mockRejectedValue(err);
    const d = await callL2LayaTierClassification({
      taskText: 'hi',
      config: { endpoint: 'https://x', model: 'm', apiKey: 'k' },
      timeoutMs: 1000,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(d.status).toBe('timeout');
    expect(d.complexity).toBeNull();
  });

  it('fetch 抛其它错 → invalid', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('boom'));
    const d = await callL2LayaTierClassification({
      taskText: 'hi',
      config: { endpoint: 'https://x', model: 'm', apiKey: 'k' },
      timeoutMs: 1000,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(d.status).toBe('invalid');
    expect(d.complexity).toBeNull();
  });
});

describe('classifyDirectByLayaChain · 主路径', () => {
  const BASE_ENV = { COWORK_L2_LAYA_ENDPOINT: 'e', COWORK_L2_LAYA_MODEL: 'm', COWORK_L2_LAYA_API_KEY: 'k' };

  const makeFetch = (impl: () => Promise<unknown>) =>
    vi.fn().mockImplementation(impl) as unknown as typeof fetch;

  const validBody = (choice: string, category = 'code:generation') => ({
    ok: true,
    status: 200,
    json: async () => ({
      answers: {
        complexity_choice: { choice },
        category_choice: { choice: category },
      },
      usage: { input_tokens: 1 },
      latency_ms: 1,
    }),
  });

  /** 2026-11-27：deps 换成三层兜底链后，兜底结果必须是完整的 L2FallbackOutcome。 */
  const fallbackOutcome = (overrides: Record<string, unknown> = {}) => ({
    classification: null as { category: string; complexity: 'simple' | 'medium' | 'complex' } | null,
    failure: null as string | null,
    model: '',
    latencyMs: 0,
    legCount: 2,
    stage: 'race' as const,
    defaultChainSkipped: false,
    ...overrides,
  });

  it('Laya valid → 不走兜底 + 产出真实 classification + source=laya + 兜底字段为空', async () => {
    const fbSpy = vi.fn();
    const fetchImpl = makeFetch(async () => validBody('complex', 'code:generation'));
    const r = await classifyDirectByLayaChain({
      taskText: 'hi',
      env: BASE_ENV,
      fetchImpl,
      timeoutMs: 1000,
      deps: { runFallbackChain: fbSpy },
    });
    expect(r.source).toBe('laya');
    expect(r.fallbackApplied).toBe(false);
    expect(r.complexity).toBe('complex');
    // 2026-11-11（D1 修订）：classification 不再恒 null —— category 是动态路由
    // 链的第一环（→ dimension → 维度重排 → 该维度 head 模型）。
    expect(r.classification).toEqual({ category: 'code:generation', complexity: 'complex' });
    // 2026-11-27：laya 命中时四枚兜底字段必须是「空」，统计侧靠它区分
    // 「没走兜底」与「走了兜底但没给判决」。
    expect(r.fallbackStage).toBeNull();
    expect(r.fallbackLegCount).toBe(0);
    expect(r.fallbackFailure).toBeNull();
    expect(r.fallbackLatencyMs).toBe(0);
    expect(fbSpy).not.toHaveBeenCalled();
  });

  it('Laya invalid → 兜底命中：source=race_fallback，四枚兜底字段透传', async () => {
    const fbSpy = vi.fn().mockResolvedValue(fallbackOutcome({
      classification: { category: 'qa:knowledge', complexity: 'medium' },
      model: 'ic-model',
      latencyMs: 240,
      legCount: 2,
      stage: 'race',
    }));
    const fetchImpl = makeFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ answers: { complexity_choice: { choice: 'bogus' } } }),
    }));
    const r = await classifyDirectByLayaChain({
      taskText: 'hi',
      env: BASE_ENV,
      fetchImpl,
      timeoutMs: 1000,
      deps: { runFallbackChain: fbSpy },
    });
    // 2026-11-27：三层链路下不再产生 'llm_fallback'（历史只读值）。
    expect(r.source).toBe('race_fallback');
    expect(r.fallbackApplied).toBe(true);
    expect(r.complexity).toBe('medium');
    expect(r.fallbackComplexity).toBe('medium');
    expect(r.fallbackStage).toBe('race');
    expect(r.fallbackLegCount).toBe(2);
    expect(r.fallbackLatencyMs).toBe(240);
    expect(fbSpy).toHaveBeenCalledTimes(1);
    // 兜底链拿到的是 fallback 自己的预算（默认 3500），不扣 laya 消耗。
    expect(fbSpy.mock.calls[0]?.[0]).toBe(DEFAULT_L2_FALLBACK_BUDGET_MS);
  });

  it('Laya timeout → 兜底无判决 → failure 由 Laya 状态决定', async () => {
    const err = new Error('aborted');
    err.name = 'TimeoutError';
    const fetchImpl = makeFetch(async () => {
      throw err;
    });
    const fbSpy = vi.fn().mockResolvedValue(fallbackOutcome({
      classification: null,
      failure: 'timeout',
      model: '',
      latencyMs: 100,
      legCount: 2,
    }));
    const r = await classifyDirectByLayaChain({
      taskText: 'hi',
      env: BASE_ENV,
      fetchImpl,
      timeoutMs: 1000,
      deps: { runFallbackChain: fbSpy },
    });
    expect(r.source).toBe('race_fallback');
    expect(r.fallbackApplied).toBe(true);
    expect(r.complexity).toBeNull();
    // P0 契约（2026-11-10）：l2Status 只认 laya 的原始失败态。
    expect(r.failure).toBe('timeout');
    expect(r.fallbackFailure).toBe('timeout');
  });

  it('兜底也失败 → failure 记 laya 原始态，兜底失败进 fallbackFailure（两源分离）', async () => {
    const fetchImpl = makeFetch(async () => ({
      ok: false,
      status: 500,
      json: async () => ({}),
    }));
    const fbSpy = vi.fn().mockResolvedValue(fallbackOutcome({
      classification: null,
      failure: 'transport-error',
      model: '',
      legCount: 2,
      defaultChainSkipped: true,
    }));
    const r = await classifyDirectByLayaChain({
      taskText: 'hi',
      env: BASE_ENV,
      fetchImpl,
      timeoutMs: 1000,
      deps: { runFallbackChain: fbSpy },
    });
    // laya 500 → transport-error；兜底腿的 transport-error 记在独立字段。
    expect(r.failure).toBe('transport-error');
    expect(r.fallbackFailure).toBe('transport-error');
    expect(r.complexity).toBeNull();
  });
});

describe('runL2FallbackChain · 三层降级分派（2026-11-27）', () => {
  const options = {
    prompt: 'hi',
    port: 1,
    model: 'ic-model',
    timeoutMs: 2500,
  } as unknown as Parameters<typeof runL2FallbackChain>[0]['options'];

  const raceResult = (overrides: Record<string, unknown> = {}) => ({
    classification: null as { category: string; complexity: 'simple' | 'medium' | 'complex' } | null,
    model: '',
    failure: null as string | null,
    legCount: 2,
    bodyBytes: 100,
    // 2026-11-27：stage 由 race 显式回报的 chained 判定，不再由 legCount 反推。
    chained: false,
    ...overrides,
  });

  it('竞速命中 → legCount=2 / stage=race / 透传 classification 与 model', async () => {
    const classifyRace = vi.fn().mockResolvedValue(raceResult({
      classification: { category: 'code:generation', complexity: 'complex' },
      model: 'ic-model',
      legCount: 2,
    }));
    const r = await runL2FallbackChain({ budgetMs: 3500, options, classifyRace });
    expect(r.classification).toEqual({ category: 'code:generation', complexity: 'complex' });
    expect(r.model).toBe('ic-model');
    expect(r.legCount).toBe(2);
    expect(r.stage).toBe('race');
    expect(r.defaultChainSkipped).toBe(false);
    expect(classifyRace).toHaveBeenCalledTimes(1);
  });

  it('竞速全灭 + 补跑命中（chained=true, legCount=3）→ stage=default_chain', async () => {
    const classifyRace = vi.fn().mockResolvedValue(raceResult({
      classification: { category: 'qa:knowledge', complexity: 'medium' },
      model: 'glm-5.1',
      legCount: 3,
      chained: true,
    }));
    const r = await runL2FallbackChain({ budgetMs: 3500, options, classifyRace });
    expect(r.stage).toBe('default_chain');
    expect(r.legCount).toBe(3);
    expect(r.model).toBe('glm-5.1');
    expect(r.defaultChainSkipped).toBe(false);
  });

  it('【回归】3 腿竞速命中（chained=false, legCount=3）→ stage 必须是 race', async () => {
    // 2026-11-27 首轮真机验证暴露：engine 通道曾把 tierClassifyModel（值为 'laya'）
    // 当竞速 model 传入，竞速变 3 腿（laya + ic-model + ic-model-bk），命中后
    // legCount=3 被旧口径（legCount>=3）误标成 default_chain。本用例锁死新口径。
    const classifyRace = vi.fn().mockResolvedValue(raceResult({
      classification: { category: 'qa:knowledge', complexity: 'simple' },
      model: 'ic-model',
      legCount: 3,
      chained: false,
    }));
    const r = await runL2FallbackChain({ budgetMs: 3500, options, classifyRace });
    expect(r.legCount).toBe(3);
    expect(r.stage).toBe('race');
    expect(r.defaultChainSkipped).toBe(false);
  });

  it('三层全挂 → classification=null / failure 取 race 汇总 / 补跑未跑则 skipped', async () => {
    const classifyRace = vi.fn().mockResolvedValue(raceResult({
      classification: null,
      model: '',
      failure: 'timeout',
      legCount: 2,
    }));
    const r = await runL2FallbackChain({ budgetMs: 3500, options, classifyRace });
    expect(r.classification).toBeNull();
    expect(r.failure).toBe('timeout');
    expect(r.model).toBe('');
    expect(r.legCount).toBe(2);
    // 竞速全灭且没发起补跑（abort / 无候选 / 预算不足）⇒ skipped。
    expect(r.defaultChainSkipped).toBe(true);
  });

  it('预算 < 300ms → 不开腿，classifyRace 不被调用', async () => {
    const classifyRace = vi.fn();
    const r = await runL2FallbackChain({ budgetMs: L2_MIN_LEG_BUDGET_MS - 1, options, classifyRace });
    expect(classifyRace).not.toHaveBeenCalled();
    expect(r.legCount).toBe(0);
    expect(r.classification).toBeNull();
    expect(r.defaultChainSkipped).toBe(true);
  });

  it('预算裁剪 → race 收到 min(options.timeoutMs, 剩余预算)', async () => {
    const classifyRace = vi.fn().mockResolvedValue(raceResult({ legCount: 2 }));
    await runL2FallbackChain({
      budgetMs: 800,
      options: { ...options, timeoutMs: 2500 },
      classifyRace,
    });
    const passed = classifyRace.mock.calls[0]?.[0] as { timeoutMs: number };
    // 预算 800 < timeout 2500，且函数入口到调用点耗时极小 → 应裁剪到 ~800。
    expect(passed.timeoutMs).toBeLessThanOrEqual(800);
    expect(passed.timeoutMs).toBeGreaterThan(L2_MIN_LEG_BUDGET_MS);
  });

  it('classifyRace 抛错 → 兜住返回空判决（不 throw 到路由主路径）', async () => {
    const classifyRace = vi.fn().mockRejectedValue(new Error('boom'));
    const r = await runL2FallbackChain({ budgetMs: 3500, options, classifyRace });
    expect(r.classification).toBeNull();
    expect(r.legCount).toBe(0);
    expect(r.defaultChainSkipped).toBe(true);
  });
});

describe('readL2FallbackBudgetMs · 预算读取', () => {
  it('缺省 → DEFAULT_L2_FALLBACK_BUDGET_MS', () => {
    expect(readL2FallbackBudgetMs({})).toBe(DEFAULT_L2_FALLBACK_BUDGET_MS);
  });

  it('env 覆盖生效', () => {
    expect(readL2FallbackBudgetMs({ [L2_FALLBACK_BUDGET_ENV]: '1200' })).toBe(1200);
  });

  it('非法/非正数 → 回默认（不允许 0 或负数把预算锁死）', () => {
    expect(readL2FallbackBudgetMs({ [L2_FALLBACK_BUDGET_ENV]: '0' })).toBe(DEFAULT_L2_FALLBACK_BUDGET_MS);
    expect(readL2FallbackBudgetMs({ [L2_FALLBACK_BUDGET_ENV]: '-5' })).toBe(DEFAULT_L2_FALLBACK_BUDGET_MS);
    expect(readL2FallbackBudgetMs({ [L2_FALLBACK_BUDGET_ENV]: 'abc' })).toBe(DEFAULT_L2_FALLBACK_BUDGET_MS);
  });
});
