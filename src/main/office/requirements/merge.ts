/**
 * 合并与冲突（P1 审查修复轮二）。
 * 规则（指导文档 §6.1 + 审查问题 1/3/4）：
 *  - supersede 仅在**可定位且已核验的依据**和**可信内部通道的用户确认**时成立；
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
  SourceBlockType,
} from '../../../shared/office/requirements/constants';
import type {
  ConflictGroup,
  Requirement,
  RequirementSourceRef,
  SourceBlock,
  SourceDocument,
  VersionRelation,
} from '../../../shared/office/requirements/types';
import { comparableValue, isIdentifier, numericValue } from './normalizeValue';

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

/** 只放行可以从文本证明兼容的组合。数量、单位及无法判定的组合保留原有规则。 */
function compatibleTextContainment(a: Requirement, b: Requirement): boolean {
  const { Contains, Equals, NotEquals } = RequirementOperator;
  if (a.operator !== Contains && b.operator !== Contains) return false;
  const required = a.operator === Contains ? a : b;
  const other = a.operator === Contains ? b : a;
  if (other.operator !== Equals && other.operator !== NotEquals) return false;
  if (typeof required.value !== 'string' || typeof other.value !== 'string' || required.unit || other.unit) return false;
  const identifier = isIdentifier(required.subject);
  if (!identifier && (numericValue(required.value) !== null || numericValue(other.value) !== null)) return false;
  const needle = normalizeForSearch(required.value);
  const text = normalizeForSearch(other.value);
  if (!needle || !text) return false;
  if (other.operator === NotEquals) return text !== needle;
  return identifier ? text === needle : text.includes(needle);
}

/** 旧快照中由混合操作符误报的开放冲突。已确认的覆盖关系不参与修正。 */
export function obsoleteTextConflicts(requirements: Requirement[], conflicts: ConflictGroup[]): Set<string> {
  const obsolete = new Set<string>();
  if (!conflicts.length) return obsolete;
  const byId = new Map(requirements.map(r => [r.id, r]));
  for (const group of conflicts) {
    if (group.resolution !== ConflictResolution.Open || group.requirementIds.length !== 2) continue;
    const [a, b] = group.requirementIds.map(id => byId.get(id));
    if (a && b && compatibleTextContainment(a, b)) obsolete.add(group.id);
  }
  return obsolete;
}

function incompatible(a: Requirement, b: Requirement): boolean {
  const { Contains, Exists, GreaterOrEqual, LessOrEqual, Equals, NotEquals } = RequirementOperator;
  // 同一范围可同时要求多个内容，也可以排除多个不同值。
  if (a.operator === b.operator && (a.operator === Exists || a.operator === Contains || a.operator === NotEquals)) return false;
  if (compatibleTextContainment(a, b)) return false;
  if (a.subject === 'section.exists' && a.operator !== NotEquals && b.operator !== NotEquals
    && ![a.operator, b.operator].some(op => op === GreaterOrEqual || op === LessOrEqual)) return false;

  const x = comparableValue(a);
  const y = comparableValue(b);
  const isBound = (op: RequirementOperator) => op === GreaterOrEqual || op === LessOrEqual;
  if (x && y && x.dimension !== y.dimension) return true;
  if (isBound(a.operator) || isBound(b.operator)) {
    if (!x || !y || ![a.operator, b.operator].every(op => isBound(op) || op === Equals)) return true;
    const lower = (op: RequirementOperator, v: number) => op === LessOrEqual ? -Infinity : v;
    const upper = (op: RequirementOperator, v: number) => op === GreaterOrEqual ? Infinity : v;
    return Math.max(lower(a.operator, x.value), lower(b.operator, y.value))
      > Math.min(upper(a.operator, x.value), upper(b.operator, y.value)) + 1e-9;
  }
  const excludesExactValue = (a.operator === NotEquals && b.operator === Equals)
    || (b.operator === NotEquals && a.operator === Equals);
  // 等值和排除共用同一比较口径。编号等非数值对象保留原文及前导零。
  const sameValue = x && y ? Math.abs(x.value - y.value) <= 1e-9 : a.value === b.value && a.unit === b.unit;
  return excludesExactValue ? sameValue : a.operator !== b.operator || !sameValue;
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
export function verifyEvidence(
  evidence: RequirementSourceRef,
  context: MergeContext,
  superseded: Requirement,
  next: Requirement,
): string | null {
  if (typeof evidence.quote !== 'string' || !evidence.quote.trim()) return '依据引文为空';
  if (!context.documents.some(d => d.id === evidence.documentId)) return '依据来源文件不存在';
  const block = context.blocks.find(b => b.sourceId === evidence.documentId && b.blockId === evidence.blockId);
  if (!block || block.type === SourceBlockType.Table || block.needsReview) return '依据来源块不存在或不可引用';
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
  if (!next.sourceVerified || !superseded.sourceVerified || next.scope !== superseded.scope
    || next.subject !== superseded.subject || next.source.documentId !== evidence.documentId
    || next.source.blockId !== evidence.blockId || next.source.page !== evidence.page
    || !normalizeForSearch(evidence.quote).includes(normalizeForSearch(next.source.quote))) {
    return '依据未覆盖同一范围内的新条款，请重新提交依据';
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
      origin: r.origin,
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
    if (typeof relation.basis !== 'string' || !relation.basis.trim()) {
      rejectedRelations.push({ relation, reason: '缺修改依据说明（basis）' });
      return;
    }
    const fingerprint = confirmationFingerprint(relation, prev, next, context);
    const expired = relation.userConfirmed === true && relation.confirmedFingerprint !== fingerprint;
    const issue = relation.evidence
      ? verifyEvidence(relation.evidence, context, prev, next) : '缺少可定位的补遗依据';
    if (issue && !expired) {
      rejectedRelations.push({ relation, reason: issue });
      return;
    }
    if (expired || relation.userConfirmed !== true) {
      const candidate: VersionRelation = {
        ...relation, userConfirmed: undefined, confirmedFingerprint: undefined,
        evidence: issue ? undefined : relation.evidence,
      };
      pendingConfirmations.push({
        relation: candidate, supersededQuote: prev.source.quote, addendumQuote: next.source.quote,
        fingerprint: confirmationFingerprint(candidate, prev, next, context),
      });
      return;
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