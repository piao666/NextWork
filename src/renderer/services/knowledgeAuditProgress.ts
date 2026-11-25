/**
 * 冲突检查进度：拆成「提取事实」与「仲裁」两段。
 *
 * - 提取事实：pending/hashing/parsing/extracting 都算这一段，进度按**已完成提取的
 *   文档数**推进（extracted/comparing/已完成的任务计入），而不是按阶段跳变；
 * - 仲裁：比较 / 模型裁决阶段，按**已完成仲裁的文档数**推进。
 *
 * 只服务面板顶部的整体进度条：批次之间由主进程串行执行，因此取“最靠后仍在跑的
 * 批次”作为活动批次，把它在整批里的完成度映射到 0~100%（前 50% 归提取、后 50%
 * 归仲裁）。没有在跑的任务时返回 null，由调用方隐藏进度条。
 */

import {
  type KnowledgeAuditJobView,
  KnowledgeAuditStatus,
} from '../../shared/knowledgeAudit/constants';

export const KnowledgeAuditPhase = {
  Extract: 'knowledgeAuditPhaseExtract',
  Arbitrate: 'knowledgeAuditPhaseArbitrate',
} as const;
export type KnowledgeAuditPhase = (typeof KnowledgeAuditPhase)[keyof typeof KnowledgeAuditPhase];

export interface KnowledgeAuditProgress {
  /** 0~100 的整数百分比。 */
  percent: number;
  phase: KnowledgeAuditPhase;
  /** 当前阶段已完成的文档数。 */
  done: number;
  /** 活动批次的总文档数。 */
  total: number;
}

/** 仍在跑（会驱动进度条）的状态 → 阶段序号；extracted 表示提取已完成、等待比较。 */
const STAGE_RANK: Record<string, number> = {
  [KnowledgeAuditStatus.Pending]: 0,
  [KnowledgeAuditStatus.Hashing]: 1,
  [KnowledgeAuditStatus.Parsing]: 2,
  [KnowledgeAuditStatus.Extracting]: 3,
  [KnowledgeAuditStatus.Extracted]: 4,
  [KnowledgeAuditStatus.Comparing]: 5,
};

/** 提取阶段结束、进入仲裁的序号。 */
const EXTRACT_DONE_RANK = 4;

/** 提取阶段在进度条里占的比重，其余归仲裁。 */
const EXTRACT_PHASE_WEIGHT = 0.5;

const isExtractDone = (job: KnowledgeAuditJobView): boolean => {
  const rank = STAGE_RANK[job.status];
  // 已离开流水线（ready/awaiting/failed…）或已进入仲裁阶段，都算提取完成。
  return rank === undefined || rank >= EXTRACT_DONE_RANK;
};

const isArbitrateDone = (job: KnowledgeAuditJobView): boolean => STAGE_RANK[job.status] === undefined;

/**
 * 选出活动批次：在跑的任务里状态最靠后的批次；并列时取任务数更多者，再并列取先
 * 出现者。返回 null 表示当前没有在跑的任务。
 */
const pickActiveBatchId = (jobs: readonly KnowledgeAuditJobView[]): string | null => {
  interface BatchStat { furthest: number; count: number; order: number }
  const stats = new Map<string, BatchStat>();
  let order = 0;
  for (const job of jobs) {
    const rank = STAGE_RANK[job.status];
    if (rank === undefined) continue;
    const existing = stats.get(job.batchId);
    if (existing) {
      existing.furthest = Math.max(existing.furthest, rank);
      existing.count += 1;
    } else {
      stats.set(job.batchId, { furthest: rank, count: 1, order: order++ });
    }
  }
  let bestId: string | null = null;
  let best: BatchStat | null = null;
  for (const [batchId, stat] of stats) {
    if (
      !best
      || stat.furthest > best.furthest
      || (stat.furthest === best.furthest && stat.count > best.count)
      || (stat.furthest === best.furthest && stat.count === best.count && stat.order < best.order)
    ) {
      best = stat;
      bestId = batchId;
    }
  }
  return bestId;
};

export function resolveKnowledgeAuditProgress(
  jobs: readonly KnowledgeAuditJobView[],
): KnowledgeAuditProgress | null {
  const activeBatchId = pickActiveBatchId(jobs);
  if (activeBatchId === null) return null;

  const batchJobs = jobs.filter((job) => job.batchId === activeBatchId);
  const total = batchJobs.length;
  if (total === 0) return null;

  const extractDone = batchJobs.filter(isExtractDone).length;
  if (extractDone < total) {
    return {
      percent: Math.round((extractDone / total) * EXTRACT_PHASE_WEIGHT * 100),
      phase: KnowledgeAuditPhase.Extract,
      done: extractDone,
      total,
    };
  }

  const arbitrateDone = batchJobs.filter(isArbitrateDone).length;
  return {
    percent: Math.round((EXTRACT_PHASE_WEIGHT + (arbitrateDone / total) * (1 - EXTRACT_PHASE_WEIGHT)) * 100),
    phase: KnowledgeAuditPhase.Arbitrate,
    done: arbitrateDone,
    total,
  };
}
