/**
 * B4：档位合并层。Engine / Direct / Cron 三通道共用的纯函数，取代各通道里各自拼的
 * `wantsStrongTier || nullTierFallback || longTaskShapeHit || tierFloor`。
 *
 * 只回答一个问题：本轮是否**申请** strong 档。不指定真实模型 —— 维度链、方向闸、
 * 可用性、视觉与手选优先级仍由各通道照旧处理（本函数不碰）。
 *
 * 合并表（按优先级）：
 *  1. L2 判 complex/reasoning              → strong  l2_decision
 *  2. L1 明确承接，带 strong 下限          → strong  l1_inherited_tier
 *  3. L3 四规则命中                        → strong  l3_high_confidence（有 L2）
 *                                                    l3_null_protection（无 L2）
 *  4. 有 L2 判决（simple/medium）或 L1 规则命中 → default l2_decision
 *  5. 分类器失败（无 L2、无 L1 规则）：
 *       继承上一轮 strong，且过轻交互否决门 → strong null_inherited_tier
 *       否则 → undecided classifier_failed（各通道按原有基线处理）
 *
 * 第 5 条只保留轻交互否决。B1 审计曾加过「上一行是否过时」「上一轮本身是不是
 * 轻交互」两道新鲜度门，2026-11-11 海总拍板**不保留**（继承的 strong 下限不按
 * 时间失效，口径与 L1 的 tierFloor 保持一致）。
 */
import type { ValidComplexity } from './directCoworkClassifyContract';
import {
  isLightInteractionShaped,
} from './directCoworkClassifyRules';

export const TIER_DECISION_SOURCES = [
  'l2_decision',
  'l1_inherited_tier',
  'l3_high_confidence',
  'l3_null_protection',
  'null_inherited_tier',
  'classifier_failed',
] as const;

export type TierDecisionSource = (typeof TIER_DECISION_SOURCES)[number];
export type TurnTier = 'strong' | 'default' | 'undecided';

export type TierDecision = {
  tier: TurnTier;
  source: TierDecisionSource;
};

export type TierDecisionInput = {
  prompt: string;
  /** L2 判决的复杂度；分类器失败 / 未跑 = null。 */
  l2Complexity: string | null;
  /** L1 规则层是否命中（含只带档位下限的命中）。 */
  l1RuleHit: boolean;
  l1TierFloor: 'strong' | null;
  /** L3 是否申请 strong（decideL3(...).strong）。 */
  l3Strong: boolean;
  /** 上一轮台账（只在分类器失败时才会被用到）；Cron 不传。 */
  inherited?: {
    tier: 'strong' | 'default' | null;
  } | null;
};

export function decideTurnTier(input: TierDecisionInput): TierDecision {
  const { l2Complexity } = input;
  const hasL2 = l2Complexity !== null;

  if (l2Complexity === 'complex' || l2Complexity === 'reasoning') {
    return { tier: 'strong', source: 'l2_decision' };
  }  if (input.l1TierFloor === 'strong') {
    return { tier: 'strong', source: 'l1_inherited_tier' };
  }
  if (input.l3Strong) {
    return { tier: 'strong', source: hasL2 ? 'l3_high_confidence' : 'l3_null_protection' };
  }
  if (hasL2 || input.l1RuleHit) {
    return { tier: 'default', source: 'l2_decision' };
  }

  const floor = input.inherited?.tier === 'strong' ? 'strong' : null;
  if (floor === 'strong' && !isLightInteractionShaped(input.prompt)) {
    return { tier: 'strong', source: 'null_inherited_tier' };
  }
  return { tier: 'undecided', source: 'classifier_failed' };
}

/** 台账 upgradeTrail.via 的历史口径：把合并来源映射回既有枚举，统计脚本不断档。 */
export function tierSourceToLedgerVia(
  source: TierDecisionSource,
): 'engine-route' | 'direct-route' | 'null-fallback' | 'long-task-shape' | 'l1-inherited' {
  switch (source) {
    case 'l1_inherited_tier':
      return 'l1-inherited';
    case 'l3_high_confidence':
      return 'long-task-shape';
    case 'l3_null_protection':
    case 'null_inherited_tier':
      return 'null-fallback';
    default:
      return 'engine-route';
  }
}

import type { ClassifyPluginIssue } from './directCoworkClassify';
import type { L2FailureReason } from './directCoworkClassifyContract';
import type { L3Decision, L3Evidence } from './directCoworkL3Rules';
import { L3_POLICY_VERSION } from './directCoworkL3Rules';
import type { RoutingLedgerEntry } from './routingLedger';
import { ROUTING_POLICY_VERSION } from './routingLedger';

/**
 * B2/B5：L2 状态。规则命中优先（没调模型）；有判决记 valid（插件字段损坏另走
 * pluginIssue，不污染 L2 档位）；没判出来就取竞速汇总的失败原因，原因未知或
 * 只是 no-verdict（流正常结束但没有可解析 JSON）时沿用旧的 null-result。
 */
export function resolveL2Status(input: {
  l1RuleHit: boolean;
  hasClassification: boolean;
  l2Failure?: L2FailureReason | null;
}): NonNullable<RoutingLedgerEntry['l2Status']> {
  if (input.l1RuleHit) return 'rule-hit';
  if (input.hasClassification) return 'valid';
  const failure = input.l2Failure;
  if (!failure || failure === 'no-verdict') return 'null-result';
  return failure;
}

/**
 * B5：把 B1–B4 的结论折成台账的分层字段。Engine 与 Direct 两个写入点共用这一个
 * 函数，口径不会漂移。全部字段都是可选追加，不碰旧字段。
 */
export function buildTierLedgerFields(input: {
  decision: TierDecision;
  l1RuleHit: boolean;
  l1TierFloor: 'strong' | null;
  hasClassification: boolean;
  /** B2/B5：分类器失败原因（竞速全灭时由 race 汇总）；有判决或没走 race 时不传。 */
  l2Failure?: L2FailureReason | null;
  /** F2：判决有效但插件字段损坏时的三分类。 */
  pluginIssue?: ClassifyPluginIssue | null;
  l3: L3Decision;
  l3Evidence?: Pick<L3Evidence, 'evidenceCodes'> | null;
  /** 本轮是否真的换了模型。 */
  upgradeApplied: boolean;
  /** 方向闸是否拦下了本次升档申请。 */
  directionGateBlocked: boolean;
  /** 是否拿到了可升档的目标模型。 */
  hasUpgradeTarget: boolean;
}): Pick<
  RoutingLedgerEntry,
  | 'routingPolicyVersion'
  | 'tierRequested'
  | 'tierDecisionSource'
  | 'l1TierFloor'
  | 'l2Status'
  | 'pluginIssue'
  | 'l3EvidenceCodes'
  | 'l3PolicyVersion'
  | 'upgradeApplied'
  | 'upgradeBlockedReason'
> {
  const requestedStrong = input.decision.tier === 'strong';
  let blocked: RoutingLedgerEntry['upgradeBlockedReason'] = null;
  if (requestedStrong && !input.upgradeApplied) {
    if (input.directionGateBlocked) blocked = 'direction-gate';
    else if (!input.hasUpgradeTarget) blocked = 'no-target';
  }
  return {
    routingPolicyVersion: ROUTING_POLICY_VERSION,
    tierRequested: input.decision.tier,
    tierDecisionSource: input.decision.source,
    l1TierFloor: input.l1TierFloor,
    l2Status: resolveL2Status(input),
    pluginIssue: input.pluginIssue ?? undefined,
    l3EvidenceCodes: input.l3Evidence?.evidenceCodes?.length ? input.l3Evidence.evidenceCodes : undefined,
    l3PolicyVersion: input.l3.mode === 'off' ? undefined : L3_POLICY_VERSION,
    upgradeApplied: input.upgradeApplied,
    upgradeBlockedReason: blocked,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// 单事实内联查询降档（2026-11-15 海总追加）
// ═════════════════════════════════════════════════════════════════════════════

export const SINGLE_FACT_DEMOTE_POLICY_VERSION = 'single-fact-demote-v1' as const;

/**
 * 台账 ruleId 槽位值：L1 未命中但降档发生时，用它与「纯 L2 判 simple」轮区分开
 * ——复用 RoutingLedgerEntry.ruleId 现有字段位，零 schema 变更。
 */
export const SINGLE_FACT_DEMOTE_RULE_ID = 'single-fact-demote' as const;

/**
 * 单值查询词表（NFKC 归一 + 小写后做子串匹配）。核心六词（海总：天气/汇率/
 * 时间/几点/股价/快递）+ 气象/时间/行情/政务四族的保守扩展。
 */
const SINGLE_FACT_QUERY_TERMS: ReadonlyArray<string> = [
  // 气象单值
  '天气',
  '气温',
  '下雨',
  '下雪',
  '台风',
  // 时间单值
  '几点',
  '时间',
  '日期',
  // 行情单值
  '汇率',
  '股价',
  '大盘',
  '油价',
  // 生活/政务单值
  '快递',
  '限行',
  '空气质量',
];

export type SingleFactDemotionInput = {
  prompt: string;
  /** L2 判档的 complexity；null（分类失败轮）不参与降档。 */
  complexity: ValidComplexity | null;
  /** L2 判档的 category；null 或非白名单直接不降。 */
  category: string | null;
  /** L1 strong 下限命中时让位（真实继承任务不降）。 */
  l1TierFloor: 'strong' | null;
  /** L3 高置信命中时让位（真实重交付不降）。 */
  l3Strong: boolean;
};

export type SingleFactDemotion = {
  complexity: ValidComplexity | null;
  demoted: boolean;
};

/**
 * 确定性降档（2026-11-15 海总追加；后端判档模型整改生效后可回调移除）。
 *
 * 背景——判档模型 xjyh-jev-1.1 把「查一个值」类短句稳定误判 complex：
 *  - 安装包实测（11-13 / 11-15）「北京今天天气如何」两轮均 qa:knowledge/complex
 *    → strong → kimi-k3.1-pro（价格指数 1.56 vs flash 0.07）；
 *  - 外测直证：criteria 明写反例（天气/汇率/时间/股价 → simple/medium）模型
 *    违令仍判 complex（confidence 0.55，两轮逐位一致）——排除措辞层；
 *  - temperature 显式注入被 systemone TypeSafe 网关 400 拒收——采样无从干预。
 * 后端整改单另提；本规则是客户端确定性止血。
 *
 * 契约（只降不升）：
 *  - 仅当 L2 判 complex/reasoning 且以下三条件全交集时才降为 simple：
 *    ① category ∈ { qa:knowledge, chitchat }（以 L2 输出为门槛）；
 *    ② 输入 NFKC 归一后 ≤ 20 字符（对齐 L1 greeting 的短句口径）；
 *    ③ 命中单值词表。
 *  - L1 strong 下限 / L3 高置信命中时让位（真实重交付仍升 strong）。
 *  - 纯函数、无 IO、0ms；不改写 category。
 *  - 调用方务必消费返回的 complexity 写台账与方向闸——否则被降档的 complex
 *    会在「那上海呢」这类短指代继承臂里复活。
 */
export function demoteSingleFactComplexity(input: SingleFactDemotionInput): SingleFactDemotion {
  const demotable = input.complexity === 'complex' || input.complexity === 'reasoning';
  if (
    !demotable ||
    input.l1TierFloor === 'strong' ||
    input.l3Strong ||
    !matchesSingleFactInlineQuery(input.prompt, input.category)
  ) {
    return { complexity: input.complexity, demoted: false };
  }
  return { complexity: 'simple', demoted: true };
}

/** 词表 + 长度 + category 白名单的匹配细节；独立导出供单测直测。 */
export function matchesSingleFactInlineQuery(prompt: string, l2Category: string | null): boolean {
  if (l2Category !== 'qa:knowledge' && l2Category !== 'chitchat') {
    return false;
  }
  const normalized = (prompt ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized || normalized.length > 20) {
    return false;
  }
  return SINGLE_FACT_QUERY_TERMS.some(term => normalized.includes(term));
}
