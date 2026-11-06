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
