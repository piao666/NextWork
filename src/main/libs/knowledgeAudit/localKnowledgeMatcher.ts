/**
 * 本地知识匹配器（开发方案 §9）。
 *
 * MVP 不使用本地向量数据库，采用分层候选筛选：
 * - 文档级：文件名/标题/关键词/实体/版本信号打分；
 * - 事实级：subject + predicate 相同（或别名映射）进入具体比较；
 * - 应用候选数量预算并标记截断。
 *
 * 本模块不输出最终冲突结论（职责边界见 §14.3）。
 */

import {
  KNOWLEDGE_AUDIT_CANDIDATE_BUDGETS,
  type LocalDocumentKnowledge,
  type LocalKnowledgeClaim,
} from '../../../shared/knowledgeAudit/constants';
import { isGenericSubject, normalizeClaimText, textSimilarity } from './claimSemantics';
import type { JudgeClaimSide } from './localConflictJudge';

// ---------------------------------------------------------------------------
// 文档引用
// ---------------------------------------------------------------------------

export interface KnowledgeDocRef {
  fileId: string;
  fileName: string;
  filePath: string;
  title?: string;
  keywords: string[];
  knowledge: LocalDocumentKnowledge;
  /** 是否本地历史缓存文档（非本次批次）。 */
  isHistory: boolean;
  /** 文件 mtime（新旧判断用）。 */
  mtimeMs?: number;
  /** 文件 SHA-256（整文件级同内容判定）。 */
  fileHash?: string;
  /** 本批次任务 ID（isHistory=false 时存在）。 */
  jobId?: string;
}

export interface DocumentRelationScore {
  score: number;
  signals: string[];
}

// ---------------------------------------------------------------------------
// 文件名版本信号（开发方案 §9.1）
// ---------------------------------------------------------------------------

const VERSION_TOKENS = [
  /[-_. ]?v(\d+(?:\.\d+)*)/i,
  /[-_. ]?第\s*(\d+)\s*版/,
  /[-_. ]?(修订版|正式版|旧版|新版|终版|草稿版|定稿版|最终版)/,
];

const stripExtension = (name: string): string => name.replace(/\.[^.\\/]+$/, '');

/**
 * 文件名归一化：剥离扩展名与版本标记。
 *
 * 返回的 base 相同表示「同一份逻辑文档的版本族」（`项目计划-v1` / `项目计划-v2`）。
 * 「精简版/详细版」这类详细程度差异不在这里靠词表识别，而由标题相似度与
 * 事实覆盖关系判断（见 titleQualifierVariant / isClaimDetailVariant）。
 */
export function normalizeFileNameForRelation(fileName: string): {
  base: string;
  versionToken?: string;
} {
  let working = stripExtension(fileName).trim().toLowerCase();
  let versionToken: string | undefined;

  let changed = true;
  while (changed) {
    changed = false;
    for (const pattern of VERSION_TOKENS) {
      const match = pattern.exec(working);
      if (match) {
        versionToken ??= match[0].replace(/^[-_.\s]+/, '');
        working = working.replace(match[0], '');
        changed = true;
      }
    }
  }

  return {
    base: working.replace(/[-_.\s]+$/g, '').trim(),
    ...(versionToken ? { versionToken } : {}),
  };
}

/** 文档级关系类型：明确版本演进 / 详细程度变体。 */
export type DocumentFamilyKind = 'version' | 'variant';

/** 判断两篇文档是否是「同一份逻辑文档的不同版本号」。 */
export function documentFamilyKind(
  a: ReturnType<typeof normalizeFileNameForRelation>,
  b: ReturnType<typeof normalizeFileNameForRelation>,
): DocumentFamilyKind | null {
  if (!a.base || a.base !== b.base) return null;
  if (a.versionToken && b.versionToken) {
    return a.versionToken === b.versionToken ? null : 'version';
  }
  if (a.versionToken || b.versionToken) return 'version';
  return null;
}

/** 文档标题归一化：去掉括号注释（（v1）/（更新）/（修订）/（A口径）），再剥离版本标记。 */
export function normalizeDocumentTopic(title?: string): string {
  if (!title) return '';
  const withoutParentheticals = title
    .normalize('NFKC')
    .replace(/[（(【\[][^）)】\]]*[）)】\]]/g, ' ');
  return normalizeFileNameForRelation(withoutParentheticals).base;
}

/** 标题里是否带明确的版本号标记（用于文档级版本族判断）。 */
export function documentTitleFamilyKind(
  aTitle?: string,
  bTitle?: string,
): DocumentFamilyKind | null {
  if (!aTitle || !bTitle) return null;
  const flatten = (title: string): string => title
    .normalize('NFKC')
    .replace(/[（(【\[]/g, ' ')
    .replace(/[）)】\]]/g, ' ');
  const a = normalizeFileNameForRelation(flatten(aTitle));
  const b = normalizeFileNameForRelation(flatten(bTitle));
  return documentFamilyKind(a, b);
}

const normalizeTitleForQualifier = (title: string): string => title
  .normalize('NFKC')
  .toLowerCase()
  .replace(/[（(【\[][^）)】\]]*[）)】\]]/g, ' ')
  .replace(/[\s\-_.·:：/\\|,，、;；"'()[\]{}]+/g, '');

interface TitleDiff {
  a: string;
  b: string;
  leftRest: string;
  rightRest: string;
}

/** 归一化标题的公共前后缀与差异片段；标题相同/为空时返回 null。 */
function titleDiff(aTitle?: string, bTitle?: string): TitleDiff | null {
  if (!aTitle || !bTitle) return null;
  const a = normalizeFileNameForRelation(normalizeTitleForQualifier(aTitle)).base;
  const b = normalizeFileNameForRelation(normalizeTitleForQualifier(bTitle)).base;
  if (!a || !b || a === b) return null;
  const minLength = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < minLength && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < minLength - prefix
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    a,
    b,
    leftRest: a.slice(prefix, a.length - suffix),
    rightRest: b.slice(prefix, b.length - suffix),
  };
}

/**
 * 标题是否是「同一主题 + 一个短限定词」的关系（如 `方案 精简版` / `方案 详细版`、
 * `项目方案 北京` / `项目方案 上海`）。不枚举具体限定词：
 *
 * - 去掉括号注释与版本号后，两标题不能完全相同（完全相同走事实比较）；
 * - 编辑相似度 ≥0.65，差异部分不能是数字（`季度报告 2026Q1/Q2` 是不同期次）；
 * - 标题至少 6 个字符（`文档A/文档B` 这种短名不足以判断）；
 * - 长度差 ≤6，避免把「摘要」和「完整操作手册」这种不同文档判成变体。
 *
 * 用编辑相似度而不是固定词表，OCR/错别字（压缩/压縮）和任意限定词都能覆盖。
 */
export function titleQualifierVariant(aTitle?: string, bTitle?: string): boolean {
  const diff = titleDiff(aTitle, bTitle);
  if (!diff) return false;
  const { a, b } = diff;
  const minLength = Math.min(a.length, b.length);
  if (minLength < 6) return false;
  if (Math.abs(a.length - b.length) > 6) return false;
  // 期次/版本号里的数字不同（2026Q1 / 2026Q2）不是详细程度差异。
  if (a.replace(/\D/g, '') !== b.replace(/\D/g, '')) return false;
  return textSimilarity(a, b) >= 0.65;
}

const sharesBigram = (a: string, b: string): boolean => {
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  for (let i = 0; i + 2 <= a.length; i += 1) {
    if (b.includes(a.slice(i, i + 2))) return true;
  }
  return false;
};

/**
 * 标题差异部分是否对应「适用范围」：`接口规范` vs `接口规范 生产版` 的差异是
 * 「生产」，命中 scope「生产环境」→ 这是范围变体，不能按详略变体跳过，
 * 仍要按事实比较（范围不同会被判为互补）。
 *
 * `精简版/详细版` 这类差异不会命中 scope，因此仍按详略变体处理。
 */
export function titleQualifierMatchesScope(
  aTitle: string | undefined,
  bTitle: string | undefined,
  leftClaims: Array<Pick<LocalKnowledgeClaim, 'scope'>>,
  rightClaims: Array<Pick<LocalKnowledgeClaim, 'scope'>>,
): boolean {
  const diff = titleDiff(aTitle, bTitle);
  if (!diff) return false;
  const rests = [diff.leftRest, diff.rightRest].filter(Boolean);
  if (rests.length === 0) return false;
  const scopes = [...leftClaims, ...rightClaims]
    .flatMap((claim) => claim.scope ?? [])
    .map((scope) => normalizeClaimText(scope).replace(/\s+/g, ''))
    .filter(Boolean);
  if (scopes.length === 0) return false;
  return rests.some((rest) => scopes.some((scope) => sharesBigram(rest, scope)));
}

// ---------------------------------------------------------------------------
// 文档级关系打分（开发方案 §9.1 信号）
// ---------------------------------------------------------------------------

const jaccard = (a: string[], b: string[]): number => {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a.map((s) => s.toLowerCase()));
  const setB = new Set(b.map((s) => s.toLowerCase()));
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection += 1;
  }
  return intersection / (setA.size + setB.size - intersection);
};

/** 文档级相关性打分。 */
export function scoreDocumentRelation(a: KnowledgeDocRef, b: KnowledgeDocRef): DocumentRelationScore {
  let score = 0;
  const signals: string[] = [];

  const normA = normalizeFileNameForRelation(a.fileName);
  const normB = normalizeFileNameForRelation(b.fileName);
  if (normA.base && normA.base === normB.base) {
    score += 0.6;
    signals.push('same_normalized_name');
    const family = documentFamilyKind(normA, normB);
    if (family === 'version') {
      score += 0.3;
      signals.push('version_pair');
    }
  }

  if (a.filePath === b.filePath) {
    score += 0.3;
    signals.push('same_path');
  }

  const titleA = a.title?.trim();
  const titleB = b.title?.trim();
  if (titleA && titleB) {
    if (titleA.toLowerCase() === titleB.toLowerCase()) {
      score += 0.3;
      signals.push('same_title');
    } else {
      const topicA = normalizeDocumentTopic(titleA);
      const topicB = normalizeDocumentTopic(titleB);
      if (topicA && topicA === topicB) {
        score += 0.3;
        signals.push('same_topic');
        const titleFamily = documentTitleFamilyKind(titleA, titleB);
        if (titleFamily === 'version') signals.push('version_pair');
      }
    }
  }

  const keywordOverlap = jaccard(a.keywords, b.keywords);
  if (keywordOverlap > 0.05) {
    score += keywordOverlap;
    signals.push('keyword_overlap');
  }

  return { score: Math.min(score, 1), signals };
}

// ---------------------------------------------------------------------------
// 事实级候选配对（开发方案 §9.2/§9.3）
// ---------------------------------------------------------------------------

export interface CandidateBudgets {
  maxHistoryDocumentsPerNewDocument: number;
  maxCandidateClaimsPerClaim: number;
  maxClaimPairsPerDocumentPair: number;
  maxJudgmentPairsPerBatch: number;
}

export interface CandidateClaimPair {
  left: JudgeClaimSide & { fileId: string; jobId?: string };
  right: JudgeClaimSide & { fileId: string; jobId?: string; isHistory: boolean };
  docRelationScore: number;
  docSignals: string[];
}

/** 候选筛选结果（开发方案 §9.3）。 */
export interface MatchCandidatesResult {
  pairs: CandidateClaimPair[];
  /** 任一预算截断了候选（历史文档上限 / 单事实候选上限 / 文档对上限 / 批次总上限）。 */
  truncated: boolean;
}

const subjectKey = (subject: string): string => subject.trim().toLowerCase().replace(/\s+/g, '');
const claimMatchKey = (claim: LocalKnowledgeClaim): string =>
  `${subjectKey(claim.subject)}|${claim.predicate.trim().toLowerCase()}`;

/**
 * 为新文档筛选候选事实对。
 *
 * others 是本批次其他文档 + 历史缓存文档；本函数按文档级得分排序、
 * 预算截断后输出 subject+predicate 匹配的事实对。
 *
 * truncated 只在预算实际丢弃合格候选时为 true（开发方案 §9.3 诚实检测）：
 * - 历史文档上限：超出上限的合格历史文档被裁剪；
 * - 单事实候选上限：左侧事实达到上限且右侧同键候选仍存在；
 * - 文档对上限：当前文档对达到上限且仍有可匹配事实；
 * - 批次总上限：配对总数达到上限且仍有候选剩余。
 */
export function matchCandidateClaimPairs(
  newDoc: KnowledgeDocRef,
  others: KnowledgeDocRef[],
  budgets: Partial<CandidateBudgets> = {},
): MatchCandidatesResult {
  const limits: CandidateBudgets = {
    ...KNOWLEDGE_AUDIT_CANDIDATE_BUDGETS,
    ...budgets,
  };

  // 候选文档排序：得分降序。
  const scored = others
    .filter((doc) => doc.fileId !== newDoc.fileId)
    .map((doc) => ({ doc, relation: scoreDocumentRelation(newDoc, doc) }))
    .sort((a, b) => b.relation.score - a.relation.score);

  // 事实键匹配的文档始终纳入（即使文档级得分低）。
  const newClaimKeys = new Set(newDoc.knowledge.claims.map(claimMatchKey));
  const eligible = scored.filter(
    ({ doc, relation }) =>
      relation.score > 0
      || doc.knowledge.claims.some((c) => newClaimKeys.has(claimMatchKey(c))),
  );

  const eligibleHistory = eligible.filter(({ doc }) => doc.isHistory);
  const historyDocs = eligibleHistory.slice(0, limits.maxHistoryDocumentsPerNewDocument);
  const batchDocs = eligible.filter(({ doc }) => !doc.isHistory);
  const selected = [...batchDocs, ...historyDocs];

  // 历史文档上限：超出上限的合格历史文档被裁剪。
  let truncated = eligibleHistory.length > historyDocs.length;

  // 判断文档自 fromIndex 起是否仍有与新文档事实键匹配的候选。
  const hasMatchableClaimsFrom = (doc: KnowledgeDocRef, fromIndex = 0): boolean =>
    doc.knowledge.claims.slice(fromIndex).some((c) => newClaimKeys.has(claimMatchKey(c)));

  const pairs: CandidateClaimPair[] = [];
  const perClaimCount = new Map<string, number>();

  for (let docIndex = 0; docIndex < selected.length; docIndex += 1) {
    const { doc, relation } = selected[docIndex];

    // 批次总上限：未处理文档（含当前）仍有可匹配事实。
    if (pairs.length >= limits.maxJudgmentPairsPerBatch) {
      const pendingMatchable = selected
        .slice(docIndex)
        .some(({ doc: candidateDoc }) => hasMatchableClaimsFrom(candidateDoc));
      truncated = truncated || pendingMatchable;
      break;
    }

    let docPairCount = 0;
    for (let claimIndex = 0; claimIndex < doc.knowledge.claims.length; claimIndex += 1) {
      const rightClaim = doc.knowledge.claims[claimIndex];

      // 文档对上限：当前文档仍有可匹配事实。
      if (docPairCount >= limits.maxClaimPairsPerDocumentPair) {
        truncated = truncated || hasMatchableClaimsFrom(doc, claimIndex);
        break;
      }
      // 批次总上限：当前文档仍有可匹配事实。
      if (pairs.length >= limits.maxJudgmentPairsPerBatch) {
        truncated = truncated || hasMatchableClaimsFrom(doc, claimIndex);
        break;
      }

      const key = claimMatchKey(rightClaim);
      if (!newClaimKeys.has(key)) continue;

      for (const leftClaim of newDoc.knowledge.claims) {
        if (claimMatchKey(leftClaim) !== key) continue;
        // 文档级关联很弱（只有零星关键词重合）时，只有具体主体才值得比较。
        // 否则「系统/功能/文档/产品」这类通用主体会把两篇无关文档配成对。
        if (
          relation.score < 0.3
          && (isGenericSubject(leftClaim.subject) || isGenericSubject(rightClaim.subject))
        ) {
          continue;
        }
        const leftCount = perClaimCount.get(leftClaim.claimId) ?? 0;
        if (leftCount >= limits.maxCandidateClaimsPerClaim) {
          // 单事实候选上限：左侧事实已满，右侧同键候选仍存在。
          truncated = true;
          continue;
        }

        pairs.push({
          left: {
            claim: leftClaim,
            fileName: newDoc.fileName,
            mtimeMs: newDoc.mtimeMs,
            fileHash: newDoc.fileHash,
            fileId: newDoc.fileId,
            jobId: newDoc.jobId,
          },
          right: {
            claim: rightClaim,
            fileName: doc.fileName,
            mtimeMs: doc.mtimeMs,
            fileHash: doc.fileHash,
            fileId: doc.fileId,
            jobId: doc.jobId,
            isHistory: doc.isHistory,
          },
          docRelationScore: relation.score,
          docSignals: relation.signals,
        });
        perClaimCount.set(leftClaim.claimId, leftCount + 1);
        docPairCount += 1;
        break; // 每个右侧事实只与首个左侧同键事实配对。
      }
    }
  }

  return { pairs, truncated };
}
