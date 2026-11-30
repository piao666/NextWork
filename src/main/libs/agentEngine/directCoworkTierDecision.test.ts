import { describe, expect, test } from 'vitest';

import {
  buildTierLedgerFields,
  decideTurnTier,
  demoteSingleFactComplexity,
  matchesSingleFactInlineQuery,
  resolveL2Status,
  SINGLE_FACT_DEMOTE_POLICY_VERSION,
  TIER_DECISION_SOURCES,
  type TierDecisionInput,
  tierSourceToLedgerVia,
} from './directCoworkTierDecision';

const base: TierDecisionInput = {
  prompt: '帮我看看这个',
  l2Complexity: null,
  l1RuleHit: false,
  l1TierFloor: null,
  l3Strong: false,
  inherited: null,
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
    ...patch,
  });

  test('前轮 strong → strong / null_inherited_tier', () => {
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

  test('缺 inherited → 不继承', () => {
    expect(decide({ inherited: undefined }))
      .toEqual({ tier: 'undecided', source: 'classifier_failed' });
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
    ['l1_inherited_tier', 'l1-inherited'],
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

describe('buildTierLedgerFields · B5 台账分层', () => {
  const l3Strict = { strong: false, ruleId: null, mode: 'strict' as const };
  const common = {
    l1RuleHit: false,
    l1TierFloor: null,
    hasClassification: true,
    l3: l3Strict,
    upgradeApplied: false,
    directionGateBlocked: false,
    hasUpgradeTarget: true,
  };

  test('L2 判 complex 且升档成功：来源 l2_decision，无阻断原因', () => {
    const fields = buildTierLedgerFields({
      ...common,
      decision: { tier: 'strong', source: 'l2_decision' },
      upgradeApplied: true,
    });
    expect(fields).toMatchObject({
      routingPolicyVersion: 'l1-l3-v3',
      tierRequested: 'strong',
      tierDecisionSource: 'l2_decision',
      l2Status: 'valid',
      upgradeApplied: true,
      upgradeBlockedReason: null,
      l3PolicyVersion: 'l3-strict-four-v1',
    });
  });

  test('申请 strong 但被方向闸拦下 → upgradeBlockedReason=direction-gate', () => {
    const fields = buildTierLedgerFields({
      ...common,
      decision: { tier: 'strong', source: 'l3_high_confidence' },
      directionGateBlocked: true,
    });
    expect(fields.upgradeApplied).toBe(false);
    expect(fields.upgradeBlockedReason).toBe('direction-gate');
  });

  test('申请 strong 但没有可用目标模型 → no-target', () => {
    const fields = buildTierLedgerFields({
      ...common,
      decision: { tier: 'strong', source: 'l2_decision' },
      hasUpgradeTarget: false,
    });
    expect(fields.upgradeBlockedReason).toBe('no-target');
  });

  test('没申请 strong 就不会有阻断原因', () => {
    const fields = buildTierLedgerFields({
      ...common,
      decision: { tier: 'default', source: 'l2_decision' },
      directionGateBlocked: true,
    });
    expect(fields.upgradeBlockedReason).toBeNull();
  });

  test('L1 规则命中 → l2Status=rule-hit；分类失败 → null-result；undecided 如实记录', () => {
    expect(buildTierLedgerFields({
      ...common,
      l1RuleHit: true,
      decision: { tier: 'default', source: 'l2_decision' },
    }).l2Status).toBe('rule-hit');
    const failed = buildTierLedgerFields({
      ...common,
      hasClassification: false,
      decision: { tier: 'undecided', source: 'classifier_failed' },
    });
    expect(failed.l2Status).toBe('null-result');
    expect(failed.tierRequested).toBe('undecided');
    expect(failed.tierDecisionSource).toBe('classifier_failed');
  });

  test('l2Status 展开：失败原因逐一落台账，no-verdict / 未知退回 null-result', () => {
    const failedWith = (l2Failure: Parameters<typeof resolveL2Status>[0]['l2Failure']) =>
      buildTierLedgerFields({
        ...common,
        hasClassification: false,
        l2Failure,
        decision: { tier: 'undecided', source: 'classifier_failed' },
      }).l2Status;
    expect(failedWith('invalid-category')).toBe('invalid-category');
    expect(failedWith('invalid-complexity')).toBe('invalid-complexity');
    expect(failedWith('timeout')).toBe('timeout');
    expect(failedWith('transport-error')).toBe('transport-error');
    expect(failedWith('cancelled')).toBe('cancelled');
    expect(failedWith('no-verdict')).toBe('null-result');
    expect(failedWith(null)).toBe('null-result');
    expect(failedWith(undefined)).toBe('null-result');
  });

  test('l2Status 优先级：规则命中 > 有判决 > 失败原因', () => {
    expect(resolveL2Status({ l1RuleHit: true, hasClassification: false, l2Failure: 'timeout' })).toBe('rule-hit');
    expect(resolveL2Status({ l1RuleHit: false, hasClassification: true, l2Failure: 'timeout' })).toBe('valid');
    expect(resolveL2Status({ l1RuleHit: false, hasClassification: false, l2Failure: 'timeout' })).toBe('timeout');
  });

  test('插件字段损坏：l2Status=valid，插件问题单独落 pluginIssue', () => {
    const fields = buildTierLedgerFields({
      ...common,
      pluginIssue: 'invalid-id',
      decision: { tier: 'default', source: 'l2_decision' },
    });
    expect(fields.l2Status).toBe('valid');
    expect(fields.pluginIssue).toBe('invalid-id');
    expect(buildTierLedgerFields({
      ...common,
      decision: { tier: 'default', source: 'l2_decision' },
    }).pluginIssue).toBeUndefined();
  });

  test('L3 证据码只透传枚举；off 模式不写策略版本', () => {
    const withCodes = buildTierLedgerFields({
      ...common,
      decision: { tier: 'strong', source: 'l3_high_confidence' },
      l3Evidence: { evidenceCodes: ['ppt:produce-deck'] },
    });
    expect(withCodes.l3EvidenceCodes).toEqual(['ppt:produce-deck']);
    const off = buildTierLedgerFields({
      ...common,
      decision: { tier: 'default', source: 'l2_decision' },
      l3: { strong: false, ruleId: null, mode: 'off' },
    });
    expect(off.l3PolicyVersion).toBeUndefined();
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2026-11-15（海总追加）：单事实内联查询降档——L2 判 complex 但「查一个值」的
// 短句按 simple 落地（xjyh-jev-1.1 误判 complex 的客户端止血，只降不升）。
// ═════════════════════════════════════════════════════════════════════════════
describe('demoteSingleFactComplexity · 单事实降档（只降不升）', () => {
  const BASE = {
    prompt: '北京今天天气如何',
    complexity: 'complex' as const,
    category: 'qa:knowledge' as string | null,
    l1TierFloor: null as 'strong' | null,
    l3Strong: false,
  };

  test('policy 版本固定：后端整改回调时按此版本移除', () => {
    expect(SINGLE_FACT_DEMOTE_POLICY_VERSION).toBe('single-fact-demote-v1');
  });

  test.each([
    ['北京今天天气如何', 'qa:knowledge', 'complex'],
    ['现在几点了', 'chitchat', 'complex'],
    ['美元汇率多少', 'qa:knowledge', 'reasoning'],
  ])('「%s」(%s/%s) → simple 降档', (prompt, category, complexity) => {
    expect(
      demoteSingleFactComplexity({ ...BASE, prompt, category, complexity: complexity as never }),
    ).toEqual({ complexity: 'simple', demoted: true });
  });

  test.each([
    ['simple', 'simple'],
    ['medium', 'medium'],
    [null, null],
  ])('L2=%s 不在降档输入域 → 原样返回', (complexity, expected) => {
    expect(
      demoteSingleFactComplexity({ ...BASE, complexity: complexity as never }),
    ).toEqual({ complexity: expected, demoted: false });
  });

  test('category 白名单排他：代码类短句即使命中词表也不降（词表误伤防线）', () => {
    expect(
      demoteSingleFactComplexity({
        prompt: '写个天气查询脚本',
        complexity: 'complex',
        category: 'code:generation',
        l1TierFloor: null,
        l3Strong: false,
      }),
    ).toEqual({ complexity: 'complex', demoted: false });
  });

  test('长度门槛：>20 字符的天气长句不降（交给 L2 原判）', () => {
    const long = '帮我详细分析一下北京今天的天气情况，包括未来三天的预报和出行建议'; // 29 字
    expect(
      demoteSingleFactComplexity({ ...BASE, prompt: long }),
    ).toEqual({ complexity: 'complex', demoted: false });
  });

  test('L3 高置信让位：真实重交付词命中时词表不拦 strong', () => {
    expect(
      demoteSingleFactComplexity({ ...BASE, l3Strong: true }),
    ).toEqual({ complexity: 'complex', demoted: false });
  });

  test('L1 strong 下限让位：短指代继承 strong 不被降档', () => {
    expect(
      demoteSingleFactComplexity({ ...BASE, l1TierFloor: 'strong' }),
    ).toEqual({ complexity: 'complex', demoted: false });
  });
});

describe('matchesSingleFactInlineQuery · 词表/长度/白名单细节', () => {
  test('NFKC 归一：全角问号不逃过匹配', () => {
    expect(matchesSingleFactInlineQuery('北京今天天气如何？', 'qa:knowledge')).toBe(true);
  });

  test('category 白名单：qa:knowledge / chitchat 之外一律 false', () => {
    expect(matchesSingleFactInlineQuery('北京今天天气如何', 'translation')).toBe(false);
    expect(matchesSingleFactInlineQuery('北京今天天气如何', null)).toBe(false);
  });

  test('空输入不匹配（防御）', () => {
    expect(matchesSingleFactInlineQuery('', 'chitchat')).toBe(false);
    expect(matchesSingleFactInlineQuery('   ', 'chitchat')).toBe(false);
  });
});
