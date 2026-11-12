import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
}));

import {
  clearServerModelMetadata,
  evaluateServerModelRunGate,
  getAllServerModelMetadata,
  resolveKnowledgeAuditModelId,
  ServerModelRunGateReason,
  updateServerModelMetadata,
} from './claudeSettings';

beforeEach(() => {
  clearServerModelMetadata();
  vi.restoreAllMocks();
});

describe('server model metadata cache', () => {
  test('preserves K3 runtime and agentic capability metadata', () => {
    expect(updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsImage: true,
      supportsVideo: true,
      supportsThinking: true,
      thinkingConfig: undefined,
      supportsToolCalling: true,
      agenticReady: true,
      contextWindow: 1_048_576,
      maxTokens: 1_048_576,
    }])).toBe(true);

    expect(getAllServerModelMetadata()).toEqual([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsImage: true,
      supportsVideo: true,
      supportsThinking: true,
      supportsToolCalling: true,
      agenticReady: true,
      contextWindow: 1_048_576,
      maxTokens: 1_048_576,
      explicitContextCache: undefined,
    }]);
  });

  test('overrides untrusted K3 capability values with the client runtime profile', () => {
    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsImage: false,
      supportsVideo: false,
      supportsThinking: false,
      supportsToolCalling: false,
      agenticReady: false,
      contextWindow: 4_096,
      maxTokens: 1_024,
    }]);

    expect(getAllServerModelMetadata()[0]).toMatchObject({
      runtimeProfile: 'moonshot-kimi-k3',
      supportsImage: true,
      supportsVideo: true,
      supportsThinking: true,
      supportsToolCalling: false,
      agenticReady: false,
      contextWindow: 1_048_576,
      maxTokens: 1_048_576,
    });
    expect(evaluateServerModelRunGate('kimi-k3-YoudaoInner')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.ToolCallingUnavailable,
    });
  });

  test('treats identical metadata as unchanged', () => {
    const metadata = [{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsToolCalling: true,
      agenticReady: false,
    }];

    expect(updateServerModelMetadata(metadata)).toBe(true);
    expect(updateServerModelMetadata(metadata)).toBe(false);
  });

  test('preserves valid thinking configuration and detects config changes', () => {
    const base = {
      modelId: 'deepseek-v4-flash',
      supportsThinking: true,
      thinkingConfig: {
        options: [
          { level: 'off', openclawLevel: 'off' },
          { level: 'high', openclawLevel: 'high' },
          { level: 'max', openclawLevel: 'xhigh' },
        ],
        defaultLevel: 'high',
      },
      requestCapabilities: ['lobsterai-options-v1', 'future-options-v2'],
    };

    expect(updateServerModelMetadata([base])).toBe(true);
    expect(getAllServerModelMetadata()[0].thinkingConfig).toEqual(base.thinkingConfig);
    expect(getAllServerModelMetadata()[0].requestCapabilities).toEqual([
      'lobsterai-options-v1',
    ]);
    expect(updateServerModelMetadata([base])).toBe(false);
    expect(updateServerModelMetadata([{
      ...base,
      thinkingConfig: { ...base.thinkingConfig, defaultLevel: 'max' },
    }])).toBe(true);
  });

  test('ignores invalid thinking configuration', () => {
    updateServerModelMetadata([{
      modelId: 'deepseek-v4-flash',
      supportsThinking: true,
      thinkingConfig: {
        options: [
          { level: 'off', openclawLevel: 'off' },
          { level: 'high', openclawLevel: 'high' },
        ],
        defaultLevel: 'max',
      },
    }]);

    expect(getAllServerModelMetadata()[0].thinkingConfig).toBeUndefined();
  });

  test('rejects an unknown runtime profile without exposing it to config consumers', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(updateServerModelMetadata([{
      modelId: 'future-model',
      runtimeProfile: 'server-controlled-compat-json',
    }])).toBe(true);
    expect(getAllServerModelMetadata()[0].runtimeProfile).toBeUndefined();
    expect(evaluateServerModelRunGate('future-model')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.RuntimeProfileUnsupported,
    });
    expect(updateServerModelMetadata([{
      modelId: 'future-model',
      runtimeProfile: 'server-controlled-compat-json',
    }])).toBe(false);
  });
});

describe('server model run gate', () => {
  test('fails closed when exact metadata is missing', () => {
    expect(evaluateServerModelRunGate('missing-model')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.MetadataMissing,
    });
  });

  test('allows ordinary server models without K3-specific gates', () => {
    updateServerModelMetadata([{
      modelId: 'qwen3.7-plus-YoudaoInner',
      supportsToolCalling: false,
      agenticReady: false,
    }]);

    expect(evaluateServerModelRunGate('qwen3.7-plus-YoudaoInner')).toMatchObject({
      allowed: true,
      metadata: { modelId: 'qwen3.7-plus-YoudaoInner' },
    });
  });

  test('requires both tool calling and agentic readiness for package K3', () => {
    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsToolCalling: false,
      agenticReady: true,
    }]);
    expect(evaluateServerModelRunGate('kimi-k3-YoudaoInner')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.ToolCallingUnavailable,
    });

    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsToolCalling: true,
      agenticReady: false,
    }]);
    expect(evaluateServerModelRunGate('kimi-k3-YoudaoInner')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.AgenticNotReady,
    });

    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsToolCalling: true,
      agenticReady: true,
    }]);
    expect(evaluateServerModelRunGate('kimi-k3-YoudaoInner')).toMatchObject({
      allowed: true,
      metadata: {
        modelId: 'kimi-k3-YoudaoInner',
        runtimeProfile: 'moonshot-kimi-k3',
      },
    });
  });

  test('falls back to the built-in K3 profile when the server omits the runtime profile', () => {
    // 2026-10-10：服务端（new-api 转发网关）从不下发 runtimeProfile，
    // 原来这里 fail-closed 把 K3 自己拦死了，见 claudeSettings.ts 的
    // evaluateServerModelRunGate 注释。命中 K3 候选时改为回退放行。
    updateServerModelMetadata([{
      modelId: 'kimi-k3',
      modelName: 'kimi-k3',
      provider: 'moonshot',
      apiFormat: 'openai',
      supportsToolCalling: true,
      agenticReady: true,
    }]);

    expect(evaluateServerModelRunGate('kimi-k3')).toMatchObject({
      allowed: true,
      metadata: {
        modelId: 'kimi-k3',
        runtimeProfile: 'moonshot-kimi-k3',
      },
    });
  });

  test('recognizes the controlled K3 package id even when provider metadata is missing', () => {
    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      apiFormat: 'openai',
      supportsToolCalling: true,
      agenticReady: true,
    }]);

    expect(evaluateServerModelRunGate('kimi-k3-YoudaoInner')).toMatchObject({
      allowed: true,
      metadata: {
        modelId: 'kimi-k3-YoudaoInner',
        runtimeProfile: 'moonshot-kimi-k3',
      },
    });
  });

  test('requires the OpenAI transport for the K3 profile', () => {
    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'anthropic',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsToolCalling: true,
      agenticReady: true,
    }]);

    expect(evaluateServerModelRunGate('kimi-k3-YoudaoInner')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.TransportUnsupported,
    });
  });
});

describe('resolveKnowledgeAuditModelId', () => {
  const seed = (models: Array<Record<string, unknown>>): void => {
    updateServerModelMetadata(models.map((model) => ({
      provider: 'server',
      apiFormat: 'openai',
      ...model,
    })));
  };

  test('returns null for an empty catalog', () => {
    expect(resolveKnowledgeAuditModelId('deepseek-v4.1-flash')).toBeNull();
  });

  test('prefers an exact catalog match for the requested id', () => {
    seed([
      { modelId: 'deepseek-v4.1-flash-1017' },
      { modelId: 'qwen3.7-max' },
    ]);
    expect(resolveKnowledgeAuditModelId('qwen3.7-max')).toBe('qwen3.7-max');
  });

  test('prefers the same family (prefix) over the server default text model', () => {
    seed([
      { modelId: 'deepseek-v4.1-flash-1017' },
      { modelId: 'doubao-seed-2-0-pro-260215', isDefaultText: 1 },
    ]);
    // 硬编码首选 deepseek-v4.1-flash 不在清单里，但同族 …-1017 在 → 取同族。
    expect(resolveKnowledgeAuditModelId('deepseek-v4.1-flash')).toBe('deepseek-v4.1-flash-1017');
  });

  test('falls back to the server default text model when no id or family matches', () => {
    seed([
      { modelId: 'glm-5.1' },
      { modelId: 'doubao-seed-2-0-pro-260215', isDefaultText: 1 },
    ]);
    expect(resolveKnowledgeAuditModelId('some-unknown-model')).toBe('doubao-seed-2-0-pro-260215');
  });

  test('prefers caller-supplied auto candidates (chat auto chain) over the server default text model', () => {
    seed([
      { modelId: 'qwen3.6-flash' },
      { modelId: 'doubao-seed-2-0-pro-260215', isDefaultText: 1 },
    ]);
    // 首选 deepseek 同族不在清单 → 走聊天 auto 实时候选链（default 档头 qwen3.6-flash）。
    expect(resolveKnowledgeAuditModelId('deepseek-v4.1-flash', ['qwen3.6-flash'])).toBe('qwen3.6-flash');
  });

  test('skips auto candidates absent from the catalog and continues the fallback chain', () => {
    seed([
      { modelId: 'glm-5.1' },
      { modelId: 'doubao-seed-2-0-pro-260215', isDefaultText: 1 },
    ]);
    expect(resolveKnowledgeAuditModelId('deepseek-v4.1-flash', ['glm-5.3', 'kimi-k2.6'])).toBe('doubao-seed-2-0-pro-260215');
  });

  test('falls back to the first flash-named text model, skipping image models', () => {
    seed([
      { modelId: 'image-doubao', modelType: 2 },
      { modelId: 'deepseek-v4.1-flash-1017' },
      { modelId: 'qwen3.7-max' },
    ]);
    expect(resolveKnowledgeAuditModelId('unknown-model')).toBe('deepseek-v4.1-flash-1017');
  });

  test('last resort is the first text model', () => {
    seed([
      { modelId: 'image-doubao', modelType: 2, isDefaultImage: 1 },
      { modelId: 'glm-5.1' },
      { modelId: 'kimi-k3' },
    ]);
    expect(resolveKnowledgeAuditModelId('missing')).toBe('glm-5.1');
  });
});

describe('server model score passthrough (2026-11-12)', () => {
  // getAllServerModelMetadata 是意图路由**唯一**的数据源
  // （main.ts 的 setModelRoutingCatalogProvider）。它与 getServerModelMetadata
  // 曾出现「单条查询带 9 个评分字段、列表查询不带」的漂移，后果是
  // resolveModelDimensionScore 连 composite 回落都拿不到 → 维度链恒等 →
  // 「按任务类别选模型」整条链路静默失效。这条断言锁住列表侧的透传。
  const SCORED_MODEL = {
    modelId: 'deepseek-v4-pro-0813',
    modelName: 'DeepSeek V4 Pro',
    provider: 'server',
    apiFormat: 'openai',
    group: '2',
    score: 65.4,
    scoreAg: 61.7,
    scoreCo: 63.3,
    scoreKn: 64.5,
    scoreMa: 66.5,
    scoreMm: 78,
    scoreRe: 80.8,
  };

  test('getAllServerModelMetadata 透传全部 9 个评分字段', () => {
    updateServerModelMetadata([SCORED_MODEL]);

    const [entry] = getAllServerModelMetadata();
    expect(entry).toMatchObject({
      score: 65.4,
      scoreAg: 61.7,
      scoreCo: 63.3,
      scoreKn: 64.5,
      scoreMa: 66.5,
      scoreMm: 78,
      scoreRe: 80.8,
      // 服务端未下发的维度保持「缺省」语义，不能变成 0 分。
      scoreMl: undefined,
      scoreIf: undefined,
    });
  });

  test('列表与单条查询的评分口径一致', () => {
    updateServerModelMetadata([SCORED_MODEL]);

    const [listed] = getAllServerModelMetadata();
    const single = evaluateServerModelRunGate(SCORED_MODEL.modelId);
    expect(single.allowed).toBe(true);
    if (!single.allowed) return;
    expect(listed.score).toBe(single.metadata.score);
    expect(listed.scoreRe).toBe(single.metadata.scoreRe);
    expect(listed.scoreMa).toBe(single.metadata.scoreMa);
  });
});
