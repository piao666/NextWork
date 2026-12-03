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
import {
  ClaimValueKind,
  claimValueKind,
  isNonComparableClaim,
  valuesComparable,
  valuesEquivalent,
} from './claimSemantics';

// 单位归一化仍在 claimSemantics（取值比较共用）；此处保留导出以兼容既有调用方。
export { normalizeClaimValue } from './claimSemantics';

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

  // 文档自身元信息与标识符（版本号、发布日期、配置路径、URL）不参与冲突判定。
  // 这是误报的主要来源：两篇无关文档都会写「最后更新：某日」「版本 v2.x」，
  // 旧逻辑会把它们当成同一属性的不同取值。
  if (isNonComparableClaim(leftClaim) || isNonComparableClaim(rightClaim)) {
    return {
      ...base,
      relationType: Relation.Related,
      confidence: 0.4,
      scopeOverlap,
      timeOverlap,
      reason: '文档元信息或标识符，不参与冲突判定',
      recommendation: 'none',
    };
  }

  // 状态相反（允许/禁止、启用/禁用）优先于取值类型判断。
  const polarityConflict =
    (leftClaim.polarity === 'positive' && rightClaim.polarity === 'negative')
    || (leftClaim.polarity === 'negative' && rightClaim.polarity === 'positive');

  // 取值等价 → same_fact。等价包括归一化值相同、分隔符差异（product.json /
  // productjson）和错别字/OCR 级差异（qwen3.6-flash / qwen3.6-f1ash）。
  if (valuesEquivalent(leftClaim, rightClaim) && !polarityConflict) {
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

  const leftKind = claimValueKind(leftClaim);
  const rightKind = claimValueKind(rightClaim);

  // 版本演进信号：明确的「替代/修订/以本版本为准」不是冲突。
  // 必须在等价判断之后：同一取值上的「修订」措辞不应把相同事实判成替代。
  if (versionSignal) {
    if (!evidenceBothSides) {
      return {
        ...base,
        relationType: Relation.Uncertain,
        confidence: 0.55,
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
      reason: '内容包含明确的版本演进信号（替代/修订/以本版本为准）',
      recommendation: 'suggest_supersedes',
    };
  }

  // 版本号差异只记录，不按冲突阻断：同一文档的版本演进由文档级版本族处理，
  // 跨文档的版本号差异（发布说明、依赖版本等）不足以证明两份知识互相矛盾。
  if (leftKind === ClaimValueKind.Version || rightKind === ClaimValueKind.Version) {
    return {
      ...base,
      relationType: Relation.Uncertain,
      confidence: 0.55,
      scopeOverlap,
      timeOverlap,
      reason: '版本号不同，仅记录版本差异，不判定为冲突',
      recommendation: 'none',
    };
  }

  // 日期取值按普通可比较值处理：文档元信息日期（发布日期/更新时间）已在上面
  // 过滤；业务日期（上线/生效/截止）不同是真实差异，仍走冲突判定。
  // 有效期明确不重叠时由下面的 timeOverlap === 'no' 分支判为版本演进。

  // 取值类型/单位族/粒度不可比（如自由文本 vs 数字、时间 vs 计数）：
  // 只能视为不同侧面的描述，不能判定为冲突。
  if (!valuesComparable(leftClaim, rightClaim) && !polarityConflict) {
    return {
      ...base,
      relationType: Relation.Complements,
      confidence: 0.6,
      scopeOverlap,
      timeOverlap,
      reason: '取值类型或粒度不可比，按不同表述处理',
      recommendation: 'none',
    };
  }

  // 版本演进优先（§10.2：有效期不重叠或明确版本词时优先识别为版本演进）。
  // §8.3：supersedes 同样要求双边原文证据，缺失时只能输出 uncertain。
  if (timeOverlap === 'no') {
    if (!evidenceBothSides) {
      return {
        ...base,
        relationType: Relation.Uncertain,
        confidence: 0.55,
        scopeOverlap,
        timeOverlap,
        reason: '有效时间不重叠但缺少双边原文证据，无法确认替代关系',
        recommendation: 'request_confirmation',
      };
    }
    return {
      ...base,
      relationType: Relation.Supersedes,
      confidence: 0.85,
      scopeOverlap,
      timeOverlap,
      reason: '有效时间不重叠，新旧版本先后生效',
      recommendation: 'suggest_supersedes',
    };
  }

  // 真实冲突判定（§10.3 七条件）。
  if (scopeOverlap) {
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
