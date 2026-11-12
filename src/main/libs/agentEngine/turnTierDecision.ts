/**
 * B4 合并层（v3《意图路由修复说明_v3》§7.2，2026-11-05 P0-B 落地）：
 * L1/L2/L3 → 本轮**请求档位**的纯决策函数。
 *
 * 为什么要有这一层：此前 Engine（openclawRuntimeAdapter）/ Direct（main.ts）/
 * Cron（main.ts resolveCronPromptTier）三通道各自手写「L2 判决 ∪ null 兜底 ∪
 * 长任务硬规则」的并集表达式，三处口径已经漂移过一次（v3 §七：Direct 缺
 * 轻交互否决，同一报障在 Direct 原样复现）。本模块把判定收敛成**一张表**，
 * 通道只保留执行边界（模型选择、维度重排、vision 优先、方向闸、手选豁免）。
 *
 * 合并表（v3 §7.2 原文，按优先级）：
 * | 条件                                  | 档位      | source              |
 * | L2 complex/reasoning                  | strong    | l2_decision         |
 * | L1 明确承接 + strong 下限             | strong    | l1_inherited_tier   |
 * | L2 simple/medium + L3 命中            | strong    | l3_high_confidence  |
 * | L2 simple/medium + L3 未命中          | default   | l2_decision         |
 * | L2 失败/null + L3 命中                | strong    | l3_null_protection  |
 * | L2 失败/null + 无 L1 下限 + L3 未命中 | undecided | classifier_failed   |
 * | 输入为空且无规则依据                  | undecided | empty_input         |
 *
 * 第三态 undecided 的语义：**不把「未知」伪装成「L2 认为 default」**。通道映射
 * （v3 §7.2 通道适配）：Engine/Direct → 不升档、按基线跑（执行上与 default 同
 * 效，差别在台账与统计口径）；Cron → 映射回既有 null，由 planCronModelFallback
 * 沿用自己的调度策略，**不得强制转 default**。
 *
 * L3 输入的现状（B3 未裁决的过渡口径）：调用方传 `isLongTaskShaped(prompt)`
 * 的命中位。B3 若裁决「四条高置信规则」，调用方换成 evaluateL3Evidence 的命中
 * 即可，本表不动；若裁决「收回本地硬规则」（霍佳彤 11-04 原方向），调用方传
 * false，L3 两行自然不触发。本函数**不预判 B3 的方向** —— 这是它能在裁决前
 * 先落地的全部原因。
 *
 * `status` 现为 v3 §7.2 签名的契约占位，判定分支暂不依赖它（当前三通道里
 * skipped 的轮次根本不会调到本函数）；保留它是为了 B5 台账分层（区分
 * failed/skipped 的记账）时不必再改三处调用方签名。
 *
 * 纯函数纪律：不读 env、不碰 IO、不依赖调用顺序、不 throw —— 分类/规则出错
 * 不得破坏聊天主链（v3 §7.2 降级安全）。
 */

/** 本轮请求档位。`undecided` ≠ default：前者是「没有判据」，后者是「判了，轻」。 */
export type TurnTier = 'strong' | 'default' | 'undecided';

/** 档位判定的来源（进日志/台账，统计按它分桶）。 */
export type TurnTierSource =
  | 'l2_decision'
  | 'l1_inherited_tier'
  | 'l3_high_confidence'
  | 'l3_null_protection'
  | 'classifier_failed'
  | 'empty_input';

export type TurnTierDecision = {
  tier: TurnTier;
  source: TurnTierSource;
};

/** complexity → strong 档的两档（与通道侧 wantsStrongTier 旧口径逐字一致）。 */
const STRONG_COMPLEXITIES: readonly string[] = ['complex', 'reasoning'];

export function decideTurnTier(input: {
  /** L2 判决（竞速胜腿或 L1 规则继承的分类）；null = 分类器没出判决。 */
  classification: { category: string; complexity: string } | null;
  /** L1 明确承接带入的档位下限（B1：继承的是下限，不是伪造的 complexity）。 */
  l1TierFloor: 'strong' | null;
  /** L3 命中位（过渡口径 = isLongTaskShaped，见文件头）。 */
  l3Hit: boolean;
  /** v3 §7.2 契约字段（见文件头「契约占位」说明）。 */
  status: 'valid' | 'failed' | 'skipped';
  /** 任务输入为空（无任何规则依据时的终态判据）。 */
  emptyInput?: boolean;
}): TurnTierDecision {
  if (input.emptyInput) {
    return { tier: 'undecided', source: 'empty_input' };
  }
  const classification = input.classification;
  // 行 1：L2 出了 complex/reasoning 判决 —— 模型判的 strong，谁也不抢来源。
  if (classification && STRONG_COMPLEXITIES.includes(classification.complexity)) {
    return { tier: 'strong', source: 'l2_decision' };
  }
  // 行 2：L1 明确承接 + 强档下限（0916：长任务超时被兜底升 strong 后的「继续」
  // 不得落回 flash；B1 §4.1：前轮 L2 simple 但实际档位 strong 的，继续轮继承
  // 的是下限，不是那个 simple）。即便 L3 也命中，来源仍记 L1 —— 表序如此。
  if (input.l1TierFloor === 'strong') {
    return { tier: 'strong', source: 'l1_inherited_tier' };
  }
  // 行 3 / 行 5：L3 命中。分类器出过判决（simple/medium）被本地规则纠正 =
  // 0928 并集语义（l3_high_confidence）；分类器没出判决靠形态保守升 =
  // 0913 §九（l3_null_protection）。两者结果同为 strong，来源分开记。
  if (input.l3Hit) {
    return classification
      ? { tier: 'strong', source: 'l3_high_confidence' }
      : { tier: 'strong', source: 'l3_null_protection' };
  }
  // 行 4：L2 判了 simple/medium —— 合法轻判决，不因孤立名词升档。
  if (classification) {
    return { tier: 'default', source: 'l2_decision' };
  }
  // 行 6：没判决、没下限、没形态 —— 未知就是未知，不伪装成 default。
  return { tier: 'undecided', source: 'classifier_failed' };
}
