import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  AUTO_FAILOVER_CANDIDATE_CHAINS,
  isAutoFailoverEligibleError,
  isAutoFailoverEnabled,
  normalizeModelIdForFailover,
  resolveNextAutoFailoverModel,
  resolveStrongTierModel,
  resolveTierForModel,
  resolveVisionCapableModel,
} from './coworkAutoFailover';

/**
 * Auto-mode failover rules (2026-09-17 leader decision ①: "auto 模式不能
 * 写死，需要有保底" — a backend-disabled model switches candidates instead
 * of erroring). Locks the switchable/unswitchable classification and the
 * candidate-chain resolution (tried-skip, catalog filter, exhaustion, ref
 * normalization).
 */
describe('isAutoFailoverEligibleError 可切换错误判定', () => {
  test('rate_limit / overloaded / server_error → 可切换', () => {
    expect(isAutoFailoverEligibleError({ failoverReason: 'rate_limit' })).toBe(true);
    expect(isAutoFailoverEligibleError({ failoverReason: 'overloaded' })).toBe(true);
    expect(isAutoFailoverEligibleError({ failoverReason: 'server_error' })).toBe(true);
  });

  test('providerRuntimeFailureKind 可切换族', () => {
    expect(isAutoFailoverEligibleError({ providerRuntimeFailureKind: 'rate_limit' })).toBe(true);
    expect(isAutoFailoverEligibleError({ providerRuntimeFailureKind: 'overloaded' })).toBe(true);
    expect(isAutoFailoverEligibleError({ providerRuntimeFailureKind: 'empty_response' })).toBe(true);
    expect(isAutoFailoverEligibleError({ providerRuntimeFailureKind: 'upstream_html' })).toBe(true);
  });

  test('LobsterAI 403（后端把模型关了）→ 可切换', () => {
    expect(isAutoFailoverEligibleError({
      provider: 'lobsterai-server',
      httpCode: '403',
    })).toBe(true);
  });

  test('auth / billing → 不切（账号问题换模型无用）', () => {
    expect(isAutoFailoverEligibleError({ failoverReason: 'auth' })).toBe(false);
    expect(isAutoFailoverEligibleError({ failoverReason: 'billing' })).toBe(false);
  });

  test('timeout → 不切（引擎 watchdog 自有恢复，切了会抖）', () => {
    expect(isAutoFailoverEligibleError({ failoverReason: 'timeout' })).toBe(false);
  });

  test('其他 provider 的 403 → 不切（不是模型下架形态）', () => {
    expect(isAutoFailoverEligibleError({ provider: 'openai', httpCode: '403' })).toBe(false);
  });

  test('无 metadata / 空对象 → 不切（未知形态给诚实报错）', () => {
    expect(isAutoFailoverEligibleError(undefined)).toBe(false);
    expect(isAutoFailoverEligibleError({})).toBe(false);
  });
});

describe('resolveNextAutoFailoverModel 候选解析', () => {
  test('strong 链按序取下一候选，跳过已试', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: ['glm-5.3'],
    })).toBe('deepseek-v4-pro-0813');
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: ['glm-5.3', 'deepseek-v4-pro-0813'],
    })).toBe('kimi-k2.6');
  });

  test('default 链独立解析', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'default',
      triedModels: ['MiniMax-M2.5'],
    })).toBe('qwen3.6-flash');
  });

  test('ref 归一化：lobsterai-server/ 前缀的 tried 同样命中', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: ['lobsterai-server/glm-5.3', 'lobsterai-server/deepseek-v4-pro-0813'],
    })).toBe('kimi-k2.6');
  });

  test('目录过滤：不在目录里的候选跳过（后端已下架不选）', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: ['deepseek-v4-pro-0813'],
      availableModelIds: new Set(['deepseek-v4-pro-0813', 'kimi-k2.6']),
    })).toBe('kimi-k2.6');
  });

  test('无目录快照 → 链不过滤照常走', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: ['deepseek-v4-pro-0813'],
      availableModelIds: null,
    })).toBe('glm-5.3');
  });

  test('链耗尽 → null（不循环，交还诚实报错）', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: [...AUTO_FAILOVER_CANDIDATE_CHAINS.strong],
    })).toBeNull();
    expect(resolveNextAutoFailoverModel({
      tier: 'default',
      triedModels: [...AUTO_FAILOVER_CANDIDATE_CHAINS.default],
    })).toBeNull();
  });

  test('目录里一个候选都没有 → null（不硬选幻觉模型）', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: [],
      availableModelIds: new Set(['some-other-model']),
    })).toBeNull();
  });
});

describe('normalizeModelIdForFailover', () => {
  test('完整 ref 剥 provider 段', () => {
    expect(normalizeModelIdForFailover('lobsterai-server/glm-5.3')).toBe('glm-5.3');
  });

  test('短 id 原样', () => {
    expect(normalizeModelIdForFailover('glm-5.3')).toBe('glm-5.3');
  });

  test('空串安全', () => {
    expect(normalizeModelIdForFailover('')).toBe('');
    expect(normalizeModelIdForFailover(undefined as unknown as string)).toBe('');
  });
});

describe('resolveStrongTierModel 升档目标', () => {
  test('无目录快照 → 链首（glm-5.3 产品指定）', () => {
    expect(resolveStrongTierModel(null)).toBe('glm-5.3');
    expect(resolveStrongTierModel(undefined)).toBe('glm-5.3');
  });

  test('目录里有链首 → 链首', () => {
    expect(resolveStrongTierModel(new Set(['glm-5.3']))).toBe('glm-5.3');
  });

  test('链首被下架 → 顺延到下一个在目录里的候选', () => {
    expect(resolveStrongTierModel(new Set(['kimi-k2.6', 'glm-5.2']))).toBe('kimi-k2.6');
  });

  test('目录里一个 strong 候选都没有 → 回落链首（不升级会漏，但仍是强档首选）', () => {
    expect(resolveStrongTierModel(new Set(['some-other-model']))).toBe('glm-5.3');
  });

  test('目录为空集 → 回落链首', () => {
    expect(resolveStrongTierModel(new Set())).toBe('glm-5.3');
  });
});

describe('resolveTierForModel 档位归属', () => {
  test('strong 链成员 → strong（含 ref 前缀）', () => {
    expect(resolveTierForModel('glm-5.3')).toBe('strong');
    expect(resolveTierForModel('lobsterai-server/deepseek-v4-pro-0813')).toBe('strong');
    expect(resolveTierForModel('kimi-k2.6')).toBe('strong');
  });

  test('default 链成员 → default', () => {
    expect(resolveTierForModel('qwen3.6-flash')).toBe('default');
    expect(resolveTierForModel('MiniMax-M2.5')).toBe('default');
  });

  test('两条链都不在 → default（保持既有行为）', () => {
    expect(resolveTierForModel('some-unknown-model')).toBe('default');
    expect(resolveTierForModel('')).toBe('default');
  });

  test('链首即当前强档，失败后被判 strong 而不是被降级进 fast 链', () => {
    const head = resolveStrongTierModel(null);
    expect(resolveTierForModel(head)).toBe('strong');
  });
});

describe('resolveVisionCapableModel 带图轮的可读图模型', () => {
  // 真实 catalog 里的可读图文本模型（2026-09-22 实测清单），故意打乱顺序传入，
  // 断言「链序优先」而不是「传入顺序优先」。
  const VISION_IDS = [
    'qwen3.6-flash',
    'doubao-seed-2-0-mini-260215',
    'kimi-k2.5',
    'MiniMax-M2.5',
    'doubao-seed-2-0-pro-260215',
    'qwen3.6-plus',
    'qwen3.5-flash',
  ];

  test('多个可读图候选 → 取 strong 链里最靠前的（kimi-k2.5 65.2）', () => {
    expect(resolveVisionCapableModel(VISION_IDS)).toBe('kimi-k2.5');
  });

  test('strong 链里的可读图模型被下架 → 顺延到 strong 链下一个可读图者（doubao-pro 63.5）', () => {
    expect(resolveVisionCapableModel(VISION_IDS.filter(id => id !== 'kimi-k2.5'))).toBe('doubao-seed-2-0-pro-260215');
  });

  test('strong 链的可读图模型全没了 → 落到 default 链最靠前者（MiniMax-M2.5 54.9）', () => {
    const defaultOnly = VISION_IDS.filter(id => id !== 'kimi-k2.5' && id !== 'doubao-seed-2-0-pro-260215'
      && id !== 'qwen3.5-flash' && id !== 'qwen3.6-plus');
    expect(resolveVisionCapableModel(defaultOnly)).toBe('MiniMax-M2.5');
  });

  test('链上一个都不命中 → 回落 catalog 首个（保序，不造假）', () => {
    expect(resolveVisionCapableModel(['brand-new-vl-model', 'another-vision'])).toBe('brand-new-vl-model');
  });

  test('ref 前缀归一化：lobsterai-server/ 前缀同样命中链序', () => {
    expect(resolveVisionCapableModel(['lobsterai-server/qwen3.6-flash', 'lobsterai-server/kimi-k2.5']))
      .toBe('kimi-k2.5');
  });

  test('空目录 / null / 空串 → null（不回落到纯文本模型，避免必 400）', () => {
    expect(resolveVisionCapableModel(null)).toBeNull();
    expect(resolveVisionCapableModel(undefined)).toBeNull();
    expect(resolveVisionCapableModel([])).toBeNull();
    expect(resolveVisionCapableModel(['', '  '])).toBeNull();
  });

  test('纯文本模型混在目录里不会被选中（调用方已过滤，这里锁住「只按传入 id 排序」契约）', () => {
    // 调用方的能力闸（supportsImage && modelType !== 2）负责剔除它们；
    // 本函数只保证不会凭空返回目录外的模型。
    expect(resolveVisionCapableModel(['kimi-k2.5'])).toBe('kimi-k2.5');
  });
});

describe('isAutoFailoverEnabled 开关', () => {
  beforeEach(() => {
    delete process.env.COWORK_AUTO_FAILOVER;
  });
  afterEach(() => {
    delete process.env.COWORK_AUTO_FAILOVER;
  });

  test('默认开（生产保底）', () => {
    expect(isAutoFailoverEnabled()).toBe(true);
  });

  test('COWORK_AUTO_FAILOVER=0 一键关（事故回退）', () => {
    process.env.COWORK_AUTO_FAILOVER = '0';
    expect(isAutoFailoverEnabled()).toBe(false);
  });
});
