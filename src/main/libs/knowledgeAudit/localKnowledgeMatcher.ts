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
  /** §18：本地文件已删除 → 证据降级（判 conflicts/supersedes 时视为无证据）。 */
  evidenceDegraded?: boolean;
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

/** 文件名归一化：剥离扩展名与版本标记。 */
export function normalizeFileNameForRelation(fileName: string): {
  base: string;
  versionToken?: string;
} {
  const noExt = stripExtension(fileName).trim().toLowerCase();
  for (const pattern of VERSION_TOKENS) {
    const match = pattern.exec(noExt);
    if (match) {
      return {
        base: noExt.replace(match[0], '').replace(/[-_.\s]+$/g, ''),
        versionToken: match[0].replace(/^[-_.\s]+/, ''),
      };
    }
  }
  return { base: noExt };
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
    if (normA.versionToken && normB.versionToken && normA.versionToken !== normB.versionToken) {
      score += 0.3;
      signals.push('version_pair');
    }
  }

  if (a.filePath === b.filePath) {
    score += 0.3;
    signals.push('same_path');
  }

  const titleA = a.title?.trim().toLowerCase();
  const titleB = b.title?.trim().toLowerCase();
  if (titleA && titleB && titleA === titleB) {
    score += 0.3;
    signals.push('same_title');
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
            // §18 证据降级：文件已删除的历史文档不再提供有效证据。
            evidenceDegraded: doc.evidenceDegraded,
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
