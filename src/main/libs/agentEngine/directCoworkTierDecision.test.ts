import { describe, expect, test } from 'vitest';

import { INHERITED_TIER_MAX_AGE_MS } from './directCoworkClassifyRules';
import {
  decideTurnTier,
  TIER_DECISION_SOURCES,
  type TierDecisionInput,
  tierSourceToLedgerVia,
} from './directCoworkTierDecision';

const NOW = Date.parse('2026-11-07T12:00:00.000Z');
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

const base: TierDecisionInput = {
  prompt: '帮我看看这个',
  l2Complexity: null,
  l1RuleHit: false,
  l1TierFloor: null,
  l3Strong: false,
  inherited: null,
  nowMs: NOW,
};
const decide = (patch: Partial<TierDecisionInput>) => decideTurnTier({ ...base, ...patch });

describe('decideTurnTier · 合并表', () => {
  test.each(['complex', 'reasoning'])('L2=%s → strong / l2_decision（L3 命中也不抢来源）', (complexity) => {
    expect(decide({ l2Complexity: complexity })).toEqual({ tier: 'strong', source: 'l2_decision' });
    expect(decide({ l2Complexity: complexity, l3Strong: true })).toEqual({ tier: 'strong', source: 'l2_decision' });
  });

  test('L1 strong 下限 + L2 simple → strong / l1_inherited_tier，不改写 L2', () => {
    expect(decide({ l2Complexity: 'simple', l1RuleHit: true, l1TierFloor: 'strong' }))
      .toEqual({ tier: 'strong', source: 'l1_inherited_tier' });
  });

  test('L1 只带下限、无分类（l2=null）也 strong', () => {
    expect(decide({ l2Complexity: null, l1RuleHit: true, l1TierFloor: 'strong' }))
      .toEqual({ tier: 'strong', source: 'l1_inherited_tier' });
  });

  test.each(['simple', 'medium'])('L2=%s + L3 命中 → strong / l3_high_confidence', (complexity) => {
    expect(decide({ l2Complexity: complexity, l3Strong: true }))
      .toEqual({ tier: 'strong', source: 'l3_high_confidence' });
  });

  test.each(['simple', 'medium'])('L2=%s + L3 未命中 → default / l2_decision', (complexity) => {
    expect(decide({ l2Complexity: complexity })).toEqual({ tier: 'default', source: 'l2_decision' });
  });

  test('L2 失败 + L3 命中 → strong / l3_null_protection', () => {
    expect(decide({ l3Strong: true })).toEqual({ tier: 'strong', source: 'l3_null_protection' });
  });

  test('L1 规则命中（如问候）且无下限 → default，不进失败分支', () => {
    expect(decide({ prompt: '你好', l2Complexity: 'simple', l1RuleHit: true }))
      .toEqual({ tier: 'default', source: 'l2_decision' });
  });

  test('L2 失败 + 无任何信号 → undecided / classifier_failed', () => {
    expect(decide({})).toEqual({ tier: 'undecided', source: 'classifier_failed' });
  });
});

describe('decideTurnTier · 分类器失败的继承臂（B1 审计遗留）', () => {
  const strongRow = (patch: Partial<NonNullable<TierDecisionInput['inherited']>> = {}) => ({
    tier: 'strong' as const,
    latestTs: minutesAgo(5),
    latestPrompt: '帮我做一个ppt，关于新能源',
    ...patch,
  });

  test('前轮 strong 且新鲜 → strong / null_inherited_tier', () => {
    expect(decide({ prompt: '按刚才的方式再来一张', inherited: strongRow() }))
      .toEqual({ tier: 'strong', source: 'null_inherited_tier' });
  });

  test('前轮 default → 不继承', () => {
    expect(decide({ inherited: strongRow({ tier: 'default' }) }))
      .toEqual({ tier: 'undecided', source: 'classifier_failed' });
  });

  test('当前是轻交互（今天星期几）→ 轻交互否决', () => {
    expect(decide({ prompt: '今天星期几', inherited: strongRow() }))
      .toEqual({ tier: 'undecided', source: 'classifier_failed' });
  });

  test('前一行超过新鲜度上限 → 不继承（此前 Engine/Direct 没有这道门）', () => {
    const stale = minutesAgo(INHERITED_TIER_MAX_AGE_MS / 60_000 + 1);
    expect(decide({ inherited: strongRow({ latestTs: stale }) }))
      .toEqual({ tier: 'undecided', source: 'classifier_failed' });
  });

  test('前一轮本身是轻交互 → 不继承（此前 Engine/Direct 没有这道门）', () => {
    expect(decide({ inherited: strongRow({ latestPrompt: '今天星期几？' }) }))
      .toEqual({ tier: 'undecided', source: 'classifier_failed' });
  });

  test('缺时间戳 / 前轮原文 → 对应的门不生效，保持旧行为', () => {
    expect(decide({ inherited: { tier: 'strong' } }))
      .toEqual({ tier: 'strong', source: 'null_inherited_tier' });
  });

  test('Cron 不传 inherited → 不继承', () => {
    expect(decide({ inherited: undefined })).toEqual({ tier: 'undecided', source: 'classifier_failed' });
  });

  test('继承臂只在失败时才看：有 L2 判决时前轮 strong 不起作用', () => {
    expect(decide({ l2Complexity: 'simple', inherited: strongRow() }))
      .toEqual({ tier: 'default', source: 'l2_decision' });
  });
});

describe('tierSourceToLedgerVia · 历史 via 口径', () => {
  test.each([
    ['l2_decision', 'engine-route'],
    ['l1_inherited_tier', 'l1-tier-floor'],
    ['l3_high_confidence', 'long-task-shape'],
    ['l3_null_protection', 'null-fallback'],
    ['null_inherited_tier', 'null-fallback'],
    ['classifier_failed', 'engine-route'],
  ] as const)('%s → %s', (source, via) => {
    expect(tierSourceToLedgerVia(source)).toBe(via);
  });

  test('覆盖全部来源枚举', () => {
    for (const source of TIER_DECISION_SOURCES) {
      expect(tierSourceToLedgerVia(source)).toBeTruthy();
    }
  });
});
