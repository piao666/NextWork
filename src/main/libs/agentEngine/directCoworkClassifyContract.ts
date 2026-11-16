/**
 * L2 分类契约（B2）：分类器输出的合法取值，Rules 与 Classify 共同导入，
 * 避免两边各抄一份、也避免 Rules → Classify 的运行时反向依赖。
 *
 * 十类 category 与榜单维度映射表 `CATEGORY_DIMENSION`（intentModelRouting.ts）
 * 的键必须一致，有测试守着。L1 规则命中的 `chitchat` 属于这十类；规则层不得
 * 再造不在此列的类别（B1 已去掉 `inherited:strong`）。
 */

export const VALID_CATEGORIES = [
  'qa:knowledge',
  'code:generation',
  'code:debugging',
  'agent:multi_step_planning',
  'writing:draft',
  'summary:short',
  'translation',
  'reasoning:math',
  'reasoning:analysis',
  'chitchat',
] as const;

export type ValidCategory = typeof VALID_CATEGORIES[number];

export const VALID_COMPLEXITIES = ['simple', 'medium', 'complex', 'reasoning'] as const;

export type ValidComplexity = typeof VALID_COMPLEXITIES[number];

export function isValidCategory(value: unknown): value is ValidCategory {
  return typeof value === 'string' && (VALID_CATEGORIES as readonly string[]).includes(value);
}

export function isValidComplexity(value: unknown): value is ValidComplexity {
  return typeof value === 'string' && (VALID_COMPLEXITIES as readonly string[]).includes(value);
}

/**
 * L2 失败原因（B2/B5）。分类器没有给出可用判决时，台账 `l2Status` 取这里的值：
 *  - invalid-category / invalid-complexity：模型回了 JSON，但枚举不在契约内；
 *  - timeout：本腿窗口耗尽；transport-error：HTTP 非 2xx / 网络 / 流错误；
 *  - cancelled：父级取消（用户停止 / 上游失败）；
 *  - no-verdict：流正常结束但没有可解析的 JSON（思考写满等），沿用 null-result 口径。
 * `invalid-plugin` 不在这里：插件字段损坏时 L2 的 category/complexity 仍然有效，
 * 它是「有判决但插件部分不可用」，由 pluginIssue 另行表达。
 */
export const L2_FAILURE_REASONS = [
  'invalid-category',
  'invalid-complexity',
  'timeout',
  'transport-error',
  'cancelled',
  'no-verdict',
] as const;

export type L2FailureReason = typeof L2_FAILURE_REASONS[number];

/** 竞速全灭时选一条最有信息量的原因：取消 > 枚举越界 > 超时 > 传输错误 > 无判决。 */
export function pickL2Failure(reasons: ReadonlyArray<L2FailureReason | null | undefined>): L2FailureReason | null {
  for (const candidate of ['cancelled', 'invalid-category', 'invalid-complexity', 'timeout', 'transport-error', 'no-verdict'] as const) {
    if (reasons.includes(candidate)) return candidate;
  }
  return null;
}
