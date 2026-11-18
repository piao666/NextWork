import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_L2_LAYA_FALLBACK_MODEL,
  DEFAULT_L2_LAYA_TIMEOUT_MS,
  L2_CHAIN_ENV,
  L2_CHAIN_MODES,
  L2_CHAIN_POLICY_VERSION,
  L2_LAYA_API_KEY_ENV,
  L2_LAYA_CRITERIA,
  L2_LAYA_CRITERIA_INSTRUCTIONS,
  L2_LAYA_ENDPOINT_ENV,
  L2_LAYA_FALLBACK_MODEL_ENV,
  L2_LAYA_MODEL_ENV,
  L2_LAYA_TIMEOUT_ENV,
  L2_SHADOW_RACE_ENV,
  buildL2LayaPayload,
  callL2LayaTierClassification,
  classifyDirectByLayaChain,
  isL2ShadowRaceEnabled,
  parseL2LayaTierDecision,
  readL2LayaCallConfig,
  readL2LayaFallbackModel,
  readL2LayaTimeoutMs,
  resolveL2ChainMode,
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

  it('Laya valid → 不走兜底 + 产出真实 classification + source=laya', async () => {
    const fbSpy = vi.fn();
    const fetchImpl = makeFetch(async () => validBody('complex', 'code:generation'));
    const r = await classifyDirectByLayaChain({
      taskText: 'hi',
      env: BASE_ENV,
      fetchImpl,
      timeoutMs: 1000,
      deps: {
        runLlmFallback: fbSpy,
      },
    });
    expect(r.source).toBe('laya');
    expect(r.fallbackApplied).toBe(false);
    expect(r.complexity).toBe('complex');
    // 2026-11-11（D1 修订）：classification 不再恒 null —— category 是动态路由
    // 链的第一环（→ dimension → 维度重排 → 该维度 head 模型）。
    expect(r.classification).toEqual({ category: 'code:generation', complexity: 'complex' });
    expect(fbSpy).not.toHaveBeenCalled();
  });

  it('Laya invalid → 单腿兜底（fallbackApplied=true, source=llm_fallback）', async () => {
    const fbSpy = vi.fn().mockResolvedValue({
      classification: { complexity: 'medium' },
      failure: null,
      model: 'ic-model',
      latencyMs: 240,
    });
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
      deps: { runLlmFallback: fbSpy },
    });
    expect(r.source).toBe('llm_fallback');
    expect(r.fallbackApplied).toBe(true);
    expect(r.complexity).toBe('medium');
    expect(r.fallbackComplexity).toBe('medium');
    expect(fbSpy).toHaveBeenCalledTimes(1);
  });

  it('Laya timeout → 兜底；兜底返回 classification=null → failure 由 Laya 状态决定', async () => {
    const err = new Error('aborted');
    err.name = 'TimeoutError';
    const fetchImpl = makeFetch(async () => {
      throw err;
    });
    const fbSpy = vi.fn().mockResolvedValue({
      classification: null,
      failure: null,
      model: 'ic-model',
      latencyMs: 100,
    });
    const r = await classifyDirectByLayaChain({
      taskText: 'hi',
      env: BASE_ENV,
      fetchImpl,
      timeoutMs: 1000,
      deps: { runLlmFallback: fbSpy },
    });
    expect(r.source).toBe('llm_fallback');
    expect(r.fallbackApplied).toBe(true);
    expect(r.complexity).toBeNull();
    expect(r.failure).toBe('timeout');
  });

  it('兜底自己也失败 → failure 用兜底腿真实 fail', async () => {
    const fetchImpl = makeFetch(async () => ({
      ok: false,
      status: 500,
      json: async () => ({}),
    }));
    const fbSpy = vi.fn().mockResolvedValue({
      classification: null,
      failure: 'transport-error',
      model: 'ic-model',
      latencyMs: 0,
    });
    const r = await classifyDirectByLayaChain({
      taskText: 'hi',
      env: BASE_ENV,
      fetchImpl,
      timeoutMs: 1000,
      deps: { runLlmFallback: fbSpy },
    });
    expect(r.failure).toBe('transport-error');
    expect(r.complexity).toBeNull();
  });
});
