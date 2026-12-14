/**
 * 合并与冲突（P1 审查修复轮二）。
 * 规则（指导文档 §6.1 + 审查问题 1/3/4）：
 *  - supersede 仅在**可定位且已核验的依据**或**可信内部通道的用户确认**时成立；
 *    MCP 工具面不接受模型自填 userConfirmed（入口层剥离）；
 *  - 空白引文不构成依据；依据不得来自被替代要求自身的来源块（自证不成立）；
 *  - 自我覆盖、关系循环、不存在 ID、缺依据 → 拒绝关系，双方保留开放冲突；
 *  - **派生状态全量重算**：调用方传入剥离派生字段的要求集合 + 全部有效关系，
 *    supersedes/supersededBy/conflictIds/conflicted 每次从零计算（审查问题 4）。
 */
import { createHash } from 'crypto';

import {
  ConflictResolution,
  ContentCheckStatus,
  ExtractionStatus,
  RequirementOperator,
} from '../../../shared/office/requirements/constants';
import type {
  ConflictGroup,
  Requirement,
  RequirementSourceRef,
  SourceBlock,
  SourceDocument,
  VersionRelation,
} from '../../../shared/office/requirements/types';

export type { VersionRelation };

export interface RejectedRelation {
  relation: VersionRelation;
  reason: string;
}

export interface MergeContext {
  documents: readonly SourceDocument[];
  blocks: readonly SourceBlock[];
}

function normalizeForSearch(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function conflictKey(requirement: Requirement): string {
  return `${requirement.subject}::${requirement.scope ?? '*'}`;
}

function incompatible(a: Requirement, b: Requirement): boolean {
  // 复核 P1：存在型 subject（section.exists 等）是集合累加，不同章节名互不冲突
  if (a.subject === b.subject && /\.exists$|^section\./.test(a.subject)) {
    return false;
  }
  // 复核 P1：存在型（exists）是集合累加，不同值互不冲突（项目概况 vs 服务方案）
  if (a.operator === RequirementOperator.Exists && b.operator === RequirementOperator.Exists) {
    return false;
  }
  if (a.operator !== b.operator) {
    // 数值上下界求交：gte 与 lte 可共存（≥10 且 ≤20 兼容）；gte 与 gte 取严不冲突；
    // 但不同对象/方向不明确时才判冲突——这里 gte vs lte 是兼容区间，不是互斥。
    const bounds: Set<string> = new Set([RequirementOperator.GreaterOrEqual, RequirementOperator.LessOrEqual]);
    if (bounds.has(a.operator) && bounds.has(b.operator) && a.operator !== b.operator) {
      // 上下界：除非上界 < 下界（空区间）才冲突，否则兼容
      const lo = a.operator === RequirementOperator.GreaterOrEqual ? a.value : b.value;
      const hi = a.operator === RequirementOperator.LessOrEqual ? a.value : b.value;
      if (typeof lo === 'number' && typeof hi === 'number' && lo > hi) {
        return true; // 空区间：≥30 且 ≤20
      }
      return false;
    }
    return true;
  }
  if (a.operator === RequirementOperator.Equals || a.operator === RequirementOperator.NotEquals) {
    return String(a.value) !== String(b.value) || (a.unit ?? '') !== (b.unit ?? '');
  }
  if (a.operator === RequirementOperator.GreaterOrEqual || a.operator === RequirementOperator.LessOrEqual) {
    return false; // 同向阈值可并存取严，不算必然冲突
  }
  return String(a.value ?? '') !== String(b.value ?? '');
}

/** 最长公共子串长度（动态规划，引文短小可接受 O(n*m)）。 */
function longestCommonSubstring(a: string, b: string): number {
  let best = 0;
  const prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = 0;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = prev[j];
      if (a[i - 1] === b[j - 1]) {
        prev[j] = diagonal + 1;
        if (prev[j] > best) best = prev[j];
      } else {
        prev[j] = 0;
      }
      diagonal = temp;
    }
  }
  return best;
}

/** 条款标识关联阈值：≥5 个连续共同字符（如"投标保证金"），避免"投标文件"类泛词误连。 */
const LINKAGE_MIN_COMMON = 5;

/**
 * 依据核验（审查问题 3，第三轮）：拆成两层——
 *  1) 引文可定位：非空、来源块存在、可检索、不得自证；
 *  2) 候选关联：依据引文与被替代要求引文
 *     存在 ≥5 字符连续共同片段仅作候选筛选，不能证明覆盖关系。
 * 无关段落即使可检索也不构成覆盖依据。
 */
function verifyEvidence(
  evidence: RequirementSourceRef,
  context: MergeContext,
  superseded: Requirement,
): string | null {
  if (!evidence.quote?.trim()) return '依据引文为空';
  if (!context.documents.some(d => d.id === evidence.documentId)) return '依据来源文件不存在';
  const block = context.blocks.find(b => b.sourceId === evidence.documentId && b.blockId === evidence.blockId);
  if (!block) return '依据来源块不存在';
  if (!normalizeForSearch(block.text).includes(normalizeForSearch(evidence.quote))) {
    return '依据引文无法在来源块中核验';
  }
  if (superseded.source.documentId === evidence.documentId && superseded.source.blockId === evidence.blockId) {
    return '依据不得来自被替代要求自身的来源块（修改依据应出自补遗/澄清文件）';
  }
  const common = longestCommonSubstring(
    normalizeForSearch(evidence.quote),
    normalizeForSearch(superseded.source.quote),
  );
  if (common < LINKAGE_MIN_COMMON) {
    return `依据可定位但未确认指向被替代条款（共同标识 ${common} 字符 < ${LINKAGE_MIN_COMMON}）；保留冲突待复核`;
  }
  return null;
}

/**
 * 候选内容指纹（审查 A）：双方条款+来源+依据的确定性 SHA-256。
 * 固定字段序序列化，不依赖对象插入顺序；任何决定性字段变化即改变指纹。
 * 覆盖：任务、双方条款 ID、主体/动作/条件/例外/标段、subject/operator/规范化值/单位、
 * 强制性、来源角色、文件哈希、块位置及引文、补遗依据和适用范围。
 */
export function confirmationFingerprint(
  relation: VersionRelation,
  superseded: Requirement,
  addendum: Requirement,
  context: MergeContext,
): string {
  const docOf = (sourceId: string | undefined): SourceDocument | undefined =>
    context.documents.find(d => d.id === sourceId);
  const blockOf = (sourceId: string | undefined, blockId: string | undefined): SourceBlock | undefined =>
    context.blocks.find(b => b.sourceId === sourceId && b.blockId === blockId);
  const summarize = (r: Requirement): unknown => {
    const doc = docOf(r.source.documentId);
    const block = blockOf(r.source.documentId, r.source.blockId);
    return {
      id: r.id,
      subject: r.subject,
      category: r.category,
      operator: r.operator,
      value: r.value,
      unit: r.unit ?? null,
      strength: r.strength,
      scope: r.scope ?? null,
      description: r.description ?? null,
      sourceDocumentId: r.source.documentId,
      sourceBlockId: r.source.blockId,
      sourceQuote: r.source.quote,
      sourcePage: r.source.page ?? null,
      sourceSection: r.source.section ?? null,
      sourceRole: doc?.role ?? null,
      sourceContentHash: doc?.contentHash ?? null,
      sourceBlockAnchor: block?.anchor ?? null,
    };
  };
  const payload = {
    relationKey: `${relation.addendumRequirementId}→${relation.supersedesRequirementId}`,
    basis: relation.basis,
    evidence: relation.evidence
      ? {
        documentId: relation.evidence.documentId,
        blockId: relation.evidence.blockId,
        quote: relation.evidence.quote,
        page: relation.evidence.page ?? null,
        section: relation.evidence.section ?? null,
        evidenceDocHash: docOf(relation.evidence.documentId)?.contentHash ?? null,
      }
      : null,
    superseded: summarize(superseded),
    addendum: summarize(addendum),
  };
  // JSON.stringify 对同构对象的键序一致（字段按对象字面量书写顺序），
  // 再对字符串哈希，避免任何后续序列化顺序差异。
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/** 检测 supersedes 图中的循环，返回参与循环的关系下标。 */
function findCycleRelations(accepted: Array<{ relation: VersionRelation; index: number }>): Set<number> {
  const edges = new Map<string, string>();
  for (const { relation } of accepted) {
    edges.set(relation.supersedesRequirementId, relation.addendumRequirementId);
  }
  const cyclic = new Set<number>();
  for (const { relation, index } of accepted) {
    let cursor = relation.addendumRequirementId;
    const visited = new Set<string>([relation.supersedesRequirementId]);
    while (cursor) {
      if (visited.has(cursor)) { cyclic.add(index); break; }
      visited.add(cursor);
      cursor = edges.get(cursor) ?? '';
    }
  }
  return cyclic;
}

export interface PendingConfirmation {
  relation: VersionRelation;
  supersededQuote: string;
  addendumQuote: string;
  /** 候选内容指纹（审查 A）：双方条款+来源+依据的确定性哈希 */
  fingerprint: string;
}

export interface MergeResult {
  requirements: Requirement[];
  conflicts: ConflictGroup[];
  rejectedRelations: RejectedRelation[];
  /** 已核验接受的关系（任务数据，持久化后每次提交重新核验） */
  acceptedRelations: VersionRelation[];
  /** 依据可定位但待产品侧用户确认的关系（不自动覆盖） */
  pendingConfirmations: PendingConfirmation[];
}

export function mergeRequirements(
  requirements: Requirement[],
  relations: readonly VersionRelation[] = [],
  context: MergeContext = { documents: [], blocks: [] },
): MergeResult {
  // 派生字段清零：全量重算的输入必须是"裸"要求（审查问题 4）
  const merged: Requirement[] = requirements.map(r => ({
    ...r,
    supersedes: undefined as string | undefined,
    supersededBy: undefined as string | undefined,
    conflictIds: undefined as string[] | undefined,
    extractionStatus: r.extractionStatus === ExtractionStatus.Conflicted
      ? (r.sourceVerified && r.contentChecks.every(c => c.status === ContentCheckStatus.Consistent) ? ExtractionStatus.Confirmed : ExtractionStatus.NeedsReview)
      : r.extractionStatus,
  }));
  const byId = new Map(merged.map(r => [r.id, r]));
  const conflicts: ConflictGroup[] = [];
  const rejectedRelations: RejectedRelation[] = [];
  const pendingConfirmations: PendingConfirmation[] = [];

  // 1) 关系预检
  const candidates: Array<{ relation: VersionRelation; index: number }> = [];
  relations.forEach((relation, index) => {
    if (relation.addendumRequirementId === relation.supersedesRequirementId) {
      rejectedRelations.push({ relation, reason: '自我覆盖不成立' });
      return;
    }
    const next = byId.get(relation.addendumRequirementId);
    const prev = byId.get(relation.supersedesRequirementId);
    if (!next || !prev) {
      rejectedRelations.push({ relation, reason: '关系指向不存在的要求 ID' });
      return;
    }
    if (!relation.basis?.trim()) {
      rejectedRelations.push({ relation, reason: '缺修改依据说明（basis）' });
      return;
    }
    if (relation.evidence) {
      const evidenceError = verifyEvidence(relation.evidence, context, prev);
      if (evidenceError) {
        rejectedRelations.push({ relation, reason: evidenceError });
        return;
      }
      // 文本重合只能提示候选；引文存在不能证明修改对象与范围。
      // 依据已核验但无可信确认 → 进入待用户确认队列（产品侧确认卡片），不自动覆盖。
      if (relation.userConfirmed !== true) {
        pendingConfirmations.push({
          relation,
          supersededQuote: prev.source.quote,
          addendumQuote: next.source.quote,
          fingerprint: confirmationFingerprint(relation, prev, next, context),
        });
        return;
      }
    } else if (relation.userConfirmed !== true) {
      rejectedRelations.push({ relation, reason: '无可定位依据且无可信用户确认；双方保留待确认' });
      return;
    }
    // 复核 B-1：已确认关系必须有确认指纹；无指纹（旧版遗留）不得沿用旧覆盖，转回待确认。
    // 有指纹但当前条款变化 → 旧确认失效，同样转回待确认（不补签老指纹）。
    if (relation.userConfirmed === true) {
      const currentFingerprint = confirmationFingerprint(relation, prev, next, context);
      if (relation.confirmedFingerprint === undefined || currentFingerprint !== relation.confirmedFingerprint) {
        // 复核 B-2：旧依据（evidence 引文）若不再支持新条款（addendum 引文已变），不得携带旧依据
        // 生成可确认候选；应要求补证。这里把 evidence 置空，卡片只能显示「缺依据待补证」。
        const evidenceStillSupports = relation.evidence
          ? normalizeForSearch(relation.evidence.quote) === normalizeForSearch(next.source.quote)
          : false;
        pendingConfirmations.push({
          relation: {
            ...relation,
            userConfirmed: undefined,
            confirmedFingerprint: undefined,
            evidence: evidenceStillSupports ? relation.evidence : undefined,
          },
          supersededQuote: prev.source.quote,
          addendumQuote: next.source.quote,
          fingerprint: currentFingerprint,
        });
        return;
      }
    }
    candidates.push({ relation, index });
  });

  // 2) 循环检测
  const cyclic = findCycleRelations(candidates);
  const accepted = candidates.filter(({ index }) => {
    if (cyclic.has(index)) {
      rejectedRelations.push({ relation: relations[index], reason: '覆盖关系成环，无法确定优先顺序' });
      return false;
    }
    return true;
  });

  // 3) 应用已核验的覆盖
  for (const { relation } of accepted) {
    const next = byId.get(relation.addendumRequirementId)!;
    const prev = byId.get(relation.supersedesRequirementId)!;
    next.supersedes = prev.id;
    prev.supersededBy = next.id;
    conflicts.push({
      id: `CFG-${conflicts.length + 1}`,
      requirementIds: [prev.id, next.id],
      reason: relation.evidence
        ? `版本覆盖（依据已核验）：${relation.basis}`
        : `版本覆盖（可信用户确认）：${relation.basis}`,
      resolution: ConflictResolution.ManuallyResolved,
      evidence: relation.evidence,
    });
  }

  // 4) 同键不可兼容且未被已核验关系解决 → 开放冲突
  const groups = new Map<string, Requirement[]>();
  for (const requirement of merged) {
    if (requirement.supersededBy) continue;
    const key = conflictKey(requirement);
    const list = groups.get(key) ?? [];
    list.push(requirement);
    groups.set(key, list);
  }
  for (const list of groups.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i];
        const b = list[j];
        if (a.supersedes === b.id || b.supersedes === a.id) continue;
        if (!incompatible(a, b)) continue;
        const group: ConflictGroup = {
          id: `CFG-${conflicts.length + 1}`,
          requirementIds: [a.id, b.id],
          reason: `同适用范围取值冲突且无已核验修改依据：${a.subject}（${String(a.value)} vs ${String(b.value)}）`,
          resolution: ConflictResolution.Open,
        };
        conflicts.push(group);
        for (const r of [a, b]) {
          r.conflictIds = [...(r.conflictIds ?? []), group.id];
          if (r.extractionStatus === ExtractionStatus.Confirmed) {
            r.extractionStatus = ExtractionStatus.Conflicted;
          }
        }
      }
    }
  }
  return {
    requirements: merged,
    conflicts,
    rejectedRelations,
    acceptedRelations: accepted.map(({ relation }) => relation),
    pendingConfirmations,
  };
}