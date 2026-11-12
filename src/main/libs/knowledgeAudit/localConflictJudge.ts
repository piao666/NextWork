/**
 * 本地冲突裁决器（开发方案 §10）。
 *
 * 纯规则 MVP（模型结构化裁决在 knowledgeAuditModelClient 就绪后接入，
 * 失败/超时/非 JSON 一律降级 uncertain，边界不变）：
 * - 单位和值归一化；
 * - 范围和时间重叠判断；
 * - 程序规则输出七种关系、双边证据要求和推荐动作；
 * - 版本演进优先于冲突判定。
 */

import {
  KNOWLEDGE_AUDIT_CONFIDENCE,
  type KnowledgeClaimPolarity,
  KnowledgeClaimStatusSignal,
  type KnowledgeJudgeRecommendation,
  type KnowledgeRelationType,
  KnowledgeRelationType as Relation,
  type LocalKnowledgeClaim,
} from '../../../shared/knowledgeAudit/constants';

// ---------------------------------------------------------------------------
// 单位归一化（开发方案 §10.2）
// ---------------------------------------------------------------------------

interface NormalizedValue {
  normalized: number;
  unit: string;
}

const TIME_UNIT_TO_MS: Record<string, number> = {
  毫秒: 1,
  微秒: 0.001,
  秒: 1000,
  分钟: 60_000,
  小时: 3_600_000,
  天: 86_400_000,
  周: 604_800_000,
  月: 2_592_000_000,
  年: 31_536_000_000,
};

const COUNT_UNITS = new Set(['个', '次', '条', '台', '张', '页', '份', '人']);

const STORAGE_UNIT_TO_BYTES: Record<string, number> = {
  GB: 1024 ** 3,
  MB: 1024 ** 2,
  KB: 1024,
  kB: 1024,
};

/** 数值 + 单位归一化；无法归一化时原样返回。 */
export function normalizeClaimValue(value: number, unit?: string): NormalizedValue {
  if (!unit) return { normalized: value, unit: 'count' };
  if (TIME_UNIT_TO_MS[unit] !== undefined) {
    return { normalized: value * TIME_UNIT_TO_MS[unit], unit: 'ms' };
  }
  if (STORAGE_UNIT_TO_BYTES[unit] !== undefined) {
    return { normalized: value * STORAGE_UNIT_TO_BYTES[unit], unit: 'bytes' };
  }
  if (COUNT_UNITS.has(unit)) {
    return { normalized: value, unit: 'count' };
  }
  if (unit === '万') return { normalized: value * 10_000, unit: 'count' };
  if (unit === '亿') return { normalized: value * 100_000_000, unit: 'count' };
  if (unit === '元') return { normalized: value, unit: 'money' };
  return { normalized: value, unit };
}

// ---------------------------------------------------------------------------
// 裁决输入 / 输出
// ---------------------------------------------------------------------------

export interface JudgeClaimSide {
  claim: LocalKnowledgeClaim;
  fileName: string;
  /** 文件 mtime（判断新旧版本用）。 */
  mtimeMs?: number;
  /** 文件 SHA-256（整文件级同内容判定，完全相同 → same_fact 满分）。 */
  fileHash?: string;
}

export interface JudgeResult {
  relationType: KnowledgeRelationType;
  confidence: number;
  subject: string;
  predicate: string;
  leftValue: string;
  rightValue: string;
  scopeOverlap: boolean;
  timeOverlap: 'yes' | 'no' | 'uncertain';
  reason: string;
  recommendation: KnowledgeJudgeRecommendation;
  /** 新旧双方是否均有原文证据（§10.3 条件 6）。 */
  evidenceBothSides: boolean;
}

const subjectKey = (subject: string): string => subject.trim().toLowerCase().replace(/\s+/g, '');

const valueText = (claim: LocalKnowledgeClaim): string =>
  `${claim.value ?? 'null'}${claim.unit ?? ''}`;

const isNumeric = (value: unknown): value is number => typeof value === 'number' && !Number.isNaN(value);

// ---------------------------------------------------------------------------
// 范围 / 时间重叠
// ---------------------------------------------------------------------------

function scopeOverlapOf(left: LocalKnowledgeClaim, right: LocalKnowledgeClaim): boolean {
  const leftScope = left.scope ?? [];
  const rightScope = right.scope ?? [];
  // 双方都未声明范围 → 视为同范围（§10.3 条件 3）。
  if (leftScope.length === 0 && rightScope.length === 0) return true;
  // 单边声明范围：声明方限定，未声明方视为全局 → 重叠。
  if (leftScope.length === 0 || rightScope.length === 0) return true;
  return leftScope.some((scope) => rightScope.includes(scope));
}

function timeOverlapOf(
  left: LocalKnowledgeClaim,
  right: LocalKnowledgeClaim,
): 'yes' | 'no' | 'uncertain' {
  const leftFrom = left.effectiveFrom;
  const leftTo = left.effectiveTo;
  const rightFrom = right.effectiveFrom;
  const rightTo = right.effectiveTo;

  if (leftFrom && leftTo && rightFrom && rightTo) {
    // 标准区间重叠。
    return leftFrom <= rightTo && rightFrom <= leftTo ? 'yes' : 'no';
  }

  // 单边有限区间 + 对侧只有 from（声称当前有效）：
  // 对侧生效点落在区间内 → 重叠，否则不重叠。
  if (leftFrom && leftTo && rightFrom) {
    return rightFrom <= leftTo && rightFrom >= leftFrom ? 'yes' : 'no';
  }
  if (rightFrom && rightTo && leftFrom) {
    return leftFrom <= rightTo && leftFrom >= rightFrom ? 'yes' : 'no';
  }

  // 双方都只有起始（都声称当前有效）→ 重叠。
  if (leftFrom && rightFrom) return 'yes';
  // 任一方完全没有时间声明 → 无法判断。
  if (leftFrom || rightFrom) return 'uncertain';
  return 'uncertain';
}

// ---------------------------------------------------------------------------
// 主裁决
// ---------------------------------------------------------------------------

/** 规则裁决一对候选事实（开发方案 §10.2/§10.3）。 */
export function judgeClaimPair(left: JudgeClaimSide, right: JudgeClaimSide): JudgeResult {
  const leftClaim = left.claim;
  const rightClaim = right.claim;
  const evidenceBothSides = leftClaim.evidence.length > 0 && rightClaim.evidence.length > 0;

  const base = {
    subject: leftClaim.subject,
    predicate: leftClaim.predicate,
    leftValue: valueText(leftClaim),
    rightValue: valueText(rightClaim),
    evidenceBothSides,
  };

  // 主体不同 → 主题相关（§9.2）。
  if (subjectKey(leftClaim.subject) !== subjectKey(rightClaim.subject)) {
    return {
      ...base,
      relationType: Relation.Related,
      confidence: 0.5,
      scopeOverlap: false,
      timeOverlap: 'uncertain',
      reason: '主体不同，仅主题或实体相关',
      recommendation: 'none',
    };
  }

  const samePredicate = leftClaim.predicate === rightClaim.predicate;
  if (!samePredicate) {
    return {
      ...base,
      relationType: Relation.Complements,
      confidence: 0.7,
      scopeOverlap: scopeOverlapOf(leftClaim, rightClaim),
      timeOverlap: timeOverlapOf(leftClaim, rightClaim),
      reason: '主体相同、属性不同，描述同一主题的不同属性',
      recommendation: 'none',
    };
  }

  // —— 主体 + 属性相同 —— //

  const scopeOverlap = scopeOverlapOf(leftClaim, rightClaim);
  const timeOverlap = timeOverlapOf(leftClaim, rightClaim);
  const versionSignal =
    leftClaim.status === KnowledgeClaimStatusSignal.VersionSignal
    || rightClaim.status === KnowledgeClaimStatusSignal.VersionSignal;

  // 值兼容性。
  let valuesCompatible: boolean | 'unknown' = 'unknown';
  if (leftClaim.normalizedValue !== undefined && rightClaim.normalizedValue !== undefined) {
    // 模型给出的规范可比值优先：时间/容量/金额已换算、开关已归一到 true/false、
    // 枚举已规范 —— 「1 分钟」与「60 秒」在这里判为同一值，不再各写各的字符串。
    valuesCompatible = String(leftClaim.normalizedValue).trim() === String(rightClaim.normalizedValue).trim();
  } else if (isNumeric(leftClaim.value) && isNumeric(rightClaim.value)) {
    const leftNorm = normalizeClaimValue(leftClaim.value, leftClaim.unit);
    const rightNorm = normalizeClaimValue(rightClaim.value, rightClaim.unit);
    valuesCompatible = leftNorm.unit === rightNorm.unit && leftNorm.normalized === rightNorm.normalized;
  } else if (typeof leftClaim.value === 'string' && typeof rightClaim.value === 'string') {
    valuesCompatible = leftClaim.value.trim() === rightClaim.value.trim();
  } else {
    valuesCompatible = leftClaim.value === rightClaim.value;
  }

  // 状态相反（允许/禁止、启用/禁用）。
  const polarityConflict =
    (leftClaim.polarity === 'positive' && rightClaim.polarity === 'negative')
    || (leftClaim.polarity === 'negative' && rightClaim.polarity === 'positive');

  // 相同值 → same_fact。置信度分层：
  // 1.0 = 文件 SHA-256 相同（内容完全一致）；
  // 0.9 = 归一化值 + 范围 + 极性全部一致；
  // 0.85 = 值兼容但范围/极性有差异。
  if (valuesCompatible === true && !polarityConflict) {
    const identicalFiles = Boolean(left.fileHash && right.fileHash && left.fileHash === right.fileHash);
    const fullyMatchingClaim = scopeOverlap && leftClaim.polarity === rightClaim.polarity;
    return {
      ...base,
      relationType: Relation.SameFact,
      confidence: identicalFiles ? 1 : fullyMatchingClaim ? 0.9 : 0.85,
      scopeOverlap,
      timeOverlap,
      reason: identicalFiles
        ? '文件 SHA-256 相同，内容完全一致'
        : '归一化后值相同，表达相同或近似事实',
      recommendation: 'none',
    };
  }

  // 版本演进优先（§10.2：有效期不重叠或明确版本词时优先识别为版本演进）。
  // §8.3：supersedes 同样要求双边原文证据，缺失时只能输出 uncertain。
  if (versionSignal || timeOverlap === 'no') {
    if (!evidenceBothSides) {
      return {
        ...base,
        relationType: Relation.Uncertain,
        confidence: 0.6,
        scopeOverlap,
        timeOverlap,
        reason: '存在版本演进信号但缺少双边原文证据，无法确认替代关系',
        recommendation: 'request_confirmation',
      };
    }
    return {
      ...base,
      relationType: Relation.Supersedes,
      confidence: 0.85,
      scopeOverlap,
      timeOverlap,
      reason: versionSignal
        ? '内容包含明确的版本演进信号（替代/修订/以本版本为准）'
        : '有效时间不重叠，新旧版本先后生效',
      recommendation: 'suggest_supersedes',
    };
  }

  // 真实冲突判定（§10.3 七条件；timeOverlap === 'no' 已由版本演进分支处理）。
  const conflictCandidate = valuesCompatible === false || polarityConflict;
  if (conflictCandidate && scopeOverlap) {
    if (!evidenceBothSides) {
      // 缺少双边证据 → 只能 uncertain（§8.3）。
      return {
        ...base,
        relationType: Relation.Uncertain,
        confidence: 0.6,
        scopeOverlap,
        timeOverlap,
        reason: '值不兼容但缺少双边原文证据，无法确认冲突',
        recommendation: 'request_confirmation',
      };
    }
    return {
      ...base,
      relationType: Relation.Contradicts,
      confidence: 0.9,
      scopeOverlap,
      timeOverlap,
      reason: polarityConflict
        ? '主体、属性和范围相同，状态相反'
        : '主体、属性和范围相同，值不兼容',
      recommendation: 'request_confirmation',
    };
  }

  // 范围不重叠的值差异 → 互补。
  if (conflictCandidate && !scopeOverlap) {
    return {
      ...base,
      relationType: Relation.Complements,
      confidence: 0.8,
      scopeOverlap,
      timeOverlap,
      reason: '适用范围不同，降低冲突概率',
      recommendation: 'none',
    };
  }

  // 时间不确定 + 值不兼容 → uncertain。
  return {
    ...base,
    relationType: Relation.Uncertain,
    confidence: 0.55,
    scopeOverlap,
    timeOverlap,
    reason: '值不兼容但时间有效性无法判断',
    recommendation: 'request_confirmation',
  };
}

/** 置信度分层（§10.5）：高置信 / 可能 / 低。 */
export function confidenceTier(confidence: number): 'high' | 'possible' | 'low' {
  if (confidence >= KNOWLEDGE_AUDIT_CONFIDENCE.highThreshold) return 'high';
  if (confidence >= KNOWLEDGE_AUDIT_CONFIDENCE.possibleThreshold) return 'possible';
  return 'low';
}

/** 极性辅助（测试与规则复用）。 */
export function isNegativePolarity(polarity: KnowledgeClaimPolarity): boolean {
  return polarity === 'negative';
}
