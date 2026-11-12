import { describe, expect, test } from 'vitest';

/**
 * B4 合并层 decideTurnTier 的合并表锁定（v3 §7.2）+ 事故锚回归。
 *
 * 事故锚（《2026-11-05-意图路由v3-与1104裁决冲突清单》C2 定下的门禁）：
 * B1/B4 会移除「分类器失败 × 无条件继承最新 strong」这条臂（0923 修复），
 * 移除前必须证明两个历史事故的形态在新表下结果不变：
 *   - 0916：nullFallback→strong 的长任务，「继续」必须保持 strong；
 *   - 0923：「按刚才的方式再来一张」不得跳档（宽承接白名单命中）。
 * 这两个锚在这里以「L1 层输出 → decideTurnTier」的两步链路锁定。
 */
import { decideTurnTier } from './turnTierDecision';
import {
  isExplicitContinuationShaped,
  matchClassificationRules,
} from './directCoworkClassifyRules';

describe('decideTurnTier · 合并表七行（v3 §7.2）', () => {
  test('行 1：L2 complex → strong / l2_decision（L3 命中也不抢来源）', () => {
    expect(decideTurnTier({
      classification: { category: 'agent:multi_step_planning', complexity: 'complex' },
      l1TierFloor: null,
      l3Hit: true,
      status: 'valid',
    })).toEqual({ tier: 'strong', source: 'l2_decision' });
  });

  test('行 1：L2 reasoning 同为 strong', () => {
    expect(decideTurnTier({
      classification: { category: 'reasoning:analysis', complexity: 'reasoning' },
      l1TierFloor: null,
      l3Hit: false,
      status: 'valid',
    })).toEqual({ tier: 'strong', source: 'l2_decision' });
  });

  test('行 2：L1 明确承接 + strong 下限 → strong / l1_inherited_tier（优先于 L3）', () => {
    expect(decideTurnTier({
      classification: null,
      l1TierFloor: 'strong',
      l3Hit: true,
      status: 'failed',
    })).toEqual({ tier: 'strong', source: 'l1_inherited_tier' });
  });

  test('行 3：L2 simple/medium + L3 命中 → strong / l3_high_confidence（0928 并集语义）', () => {
    expect(decideTurnTier({
      classification: { category: 'writing:draft', complexity: 'simple' },
      l1TierFloor: null,
      l3Hit: true,
      status: 'valid',
    })).toEqual({ tier: 'strong', source: 'l3_high_confidence' });
  });

  test('行 4：L2 simple/medium + L3 未命中 → default / l2_decision', () => {
    expect(decideTurnTier({
      classification: { category: 'chitchat', complexity: 'simple' },
      l1TierFloor: null,
      l3Hit: false,
      status: 'valid',
    })).toEqual({ tier: 'default', source: 'l2_decision' });
  });

  test('行 5：L2 失败/null + L3 命中 → strong / l3_null_protection（0913 §九）', () => {
    expect(decideTurnTier({
      classification: null,
      l1TierFloor: null,
      l3Hit: true,
      status: 'failed',
    })).toEqual({ tier: 'strong', source: 'l3_null_protection' });
  });

  test('行 6：L2 失败/null + 无下限 + L3 未命中 → undecided / classifier_failed', () => {
    expect(decideTurnTier({
      classification: null,
      l1TierFloor: null,
      l3Hit: false,
      status: 'failed',
    })).toEqual({ tier: 'undecided', source: 'classifier_failed' });
  });

  test('行 7：空输入 → undecided / empty_input（优先于一切）', () => {
    expect(decideTurnTier({
      classification: null,
      l1TierFloor: 'strong',
      l3Hit: true,
      status: 'valid',
      emptyInput: true,
    })).toEqual({ tier: 'undecided', source: 'empty_input' });
  });

  test('行 2 变体：L1 下限 + L2 simple 并存 → strong（B1 §4.1 的核心形态）', () => {
    expect(decideTurnTier({
      classification: { category: 'writing:draft', complexity: 'simple' },
      l1TierFloor: 'strong',
      l3Hit: false,
      status: 'valid',
    })).toEqual({ tier: 'strong', source: 'l1_inherited_tier' });
  });
});

describe('decideTurnTier · 事故锚回归（C2 门禁，B1/B4 落地前置条件）', () => {
  test('0916 锚：nullFallback→strong 后的「继续」必须保持 strong', () => {
    // 事故形态：长任务轮分类器超时（null），被长任务形态兜底升 strong；
    // 下一轮「继续」没有可继承的非空分类（上一轮 result=null），只有最新行
    // 的有效档位 strong。旧修复靠 short-anaphora-tier；B1 起靠 tierFloor。
    const l1 = matchClassificationRules({
      prompt: '继续',
      inheritedClassification: null,
      inheritedTier: 'strong',
    });
    expect(l1).toEqual({
      ruleId: 'short-anaphora-tier',
      classification: null,
      tierFloor: 'strong',
      inherited: true,
    });
    const decision = decideTurnTier({
      classification: l1?.classification ?? null,
      l1TierFloor: l1?.tierFloor ?? null,
      l3Hit: false,
      status: 'failed',
    });
    expect(decision).toEqual({ tier: 'strong', source: 'l1_inherited_tier' });
  });

  test('0923 锚：「按刚才的方式再来一张」不得跳档（宽承接白名单命中）', () => {
    // 事故形态：生图会话第一轮 strong、第二轮这句自然延续说法不在旧指代
    // 白名单里，相邻两轮档位跳变。旧修复 = null 继承不再要求句式白名单；
    // B1 换路 = 宽承接白名单必须接住这句（否则旧修复被拆、锚复发）。
    expect(isExplicitContinuationShaped('按刚才的方式再来一张')).toBe(true);
    const l1 = matchClassificationRules({
      prompt: '按刚才的方式再来一张',
      inheritedClassification: null,
      inheritedTier: 'strong',
    });
    expect(l1?.tierFloor).toBe('strong');
    const decision = decideTurnTier({
      classification: null,
      l1TierFloor: l1?.tierFloor ?? null,
      l3Hit: false,
      status: 'failed',
    });
    expect(decision.tier).toBe('strong');
  });

  test('0926/B1 §4.1 锚：前轮 L2 simple 但实际档位 strong，「继续」继承下限而非 simple', () => {
    // 事故形态：PPT 轮分类器正常返回 writing:draft/simple，本地长任务硬规则
    // 把该轮升到 strong（台账 tier=strong、result=simple）。「继续」旧实现只
    // 继承非空分类 → simple → 掉回 flash。B1 修复：分类照旧继承（维度上下文），
    // 档位吃 tierFloor。
    const l1 = matchClassificationRules({
      prompt: '继续',
      inheritedClassification: { category: 'writing:draft', complexity: 'simple' },
      inheritedTier: 'strong',
    });
    expect(l1?.classification).toEqual({ category: 'writing:draft', complexity: 'simple' });
    expect(l1?.tierFloor).toBe('strong');
    const decision = decideTurnTier({
      classification: l1?.classification ?? null,
      l1TierFloor: l1?.tierFloor ?? null,
      l3Hit: false,
      status: 'valid',
    });
    expect(decision).toEqual({ tier: 'strong', source: 'l1_inherited_tier' });
  });

  test('1003 反向锚：跨话题轻问（分类器失败）不再继承上一轮 strong', () => {
    // 事故形态：复杂任务跑完后顺手问「今天礼拜几」，分类器超时 → 旧继承臂
    // 把 strong 带给一句寒暄。旧修复 = isLightInteractionShaped 否决；B1 起
    // 结构性解决：轻问不是明确承接 → 无下限 → undecided（通道按基线跑）。
    expect(isExplicitContinuationShaped('今天礼拜几')).toBe(false);
    const decision = decideTurnTier({
      classification: null,
      l1TierFloor: null,
      l3Hit: false,
      status: 'failed',
    });
    expect(decision).toEqual({ tier: 'undecided', source: 'classifier_failed' });
  });
});
