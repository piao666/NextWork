import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  AUTO_FAILOVER_CANDIDATE_CHAINS,
  isAutoFailoverEligibleError,
  isAutoFailoverEnabled,
  normalizeModelIdForFailover,
  resolveNextAutoFailoverModel,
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
      triedModels: ['deepseek-v4-pro-0813'],
    })).toBe('glm-5.3');
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: ['deepseek-v4-pro-0813', 'glm-5.3'],
    })).toBe('glm-5.2');
  });

  test('default 链独立解析', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'default',
      triedModels: ['deepseek-v4-flash-0731'],
    })).toBe('qwen3.6-flash');
  });

  test('ref 归一化：lobsterai-server/ 前缀的 tried 同样命中', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: ['lobsterai-server/deepseek-v4-pro-0813', 'lobsterai-server/glm-5.3'],
    })).toBe('glm-5.2');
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
