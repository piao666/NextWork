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
 *       继承上一轮 strong，且过两道门（新鲜度 / 轻交互否决）→ strong null_inherited_tier
 *       否则 → undecided classifier_failed（各通道按原有基线处理）
 *
 * 第 5 条的新鲜度门是 B1 审计遗留：此前 Engine/Direct 的失败继承臂只有轻交互否决，
 * 没有「上一行是否过时」「上一轮本身是不是轻交互」两道门，与 L1 的 tierFloor 口径不一致。
 */
import {
  isLightInteractionShaped,
  resolveInheritedTierFloor,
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
    latestTs?: string | null;
    latestPrompt?: string | null;
  } | null;
  nowMs?: number;
};

export function decideTurnTier(input: TierDecisionInput): TierDecision {
  const { l2Complexity } = input;
  const hasL2 = l2Complexity !== null;

  if (l2Complexity === 'complex' || l2Complexity === 'reasoning') {
    return { tier: 'strong', source: 'l2_decision' };
  }
  if (input.l1TierFloor === 'strong') {
    return { tier: 'strong', source: 'l1_inherited_tier' };
  }
  if (input.l3Strong) {
    return { tier: 'strong', source: hasL2 ? 'l3_high_confidence' : 'l3_null_protection' };
  }
  if (hasL2 || input.l1RuleHit) {
    return { tier: 'default', source: 'l2_decision' };
  }

  const floor = input.inherited
    ? resolveInheritedTierFloor({
      inheritedTier: input.inherited.tier,
      latestTs: input.inherited.latestTs,
      latestPrompt: input.inherited.latestPrompt,
      nowMs: input.nowMs,
    })
    : null;
  if (floor === 'strong' && !isLightInteractionShaped(input.prompt)) {
    return { tier: 'strong', source: 'null_inherited_tier' };
  }
  return { tier: 'undecided', source: 'classifier_failed' };
}

/** 台账 upgradeTrail.via 的历史口径：把合并来源映射回既有枚举，统计脚本不断档。 */
export function tierSourceToLedgerVia(
  source: TierDecisionSource,
): 'engine-route' | 'direct-route' | 'null-fallback' | 'long-task-shape' | 'l1-tier-floor' {
  switch (source) {
    case 'l1_inherited_tier':
      return 'l1-tier-floor';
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
