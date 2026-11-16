import { describe, expect, test } from 'vitest';

import {
  type KnowledgeAuditJobView,
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
} from '../../shared/knowledgeAudit/constants';
import { KnowledgeAuditPhase, resolveKnowledgeAuditProgress } from './knowledgeAuditProgress';

const job = (
  status: KnowledgeAuditStatus,
  overrides: Partial<KnowledgeAuditJobView> = {},
): KnowledgeAuditJobView => ({
  jobId: 'job',
  batchId: 'batch',
  fileName: 'doc.md',
  sourceType: KnowledgeAuditSourceType.Manual,
  status,
  hasUnresolvedBlocking: false,
  selected: false,
  uploaded: false,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

describe('resolveKnowledgeAuditProgress', () => {
  test('returns null when nothing is running', () => {
    expect(resolveKnowledgeAuditProgress([
      job(KnowledgeAuditStatus.ReadyForSelection),
      job(KnowledgeAuditStatus.AwaitingReview),
      job(KnowledgeAuditStatus.Failed),
    ])).toBeNull();
    expect(resolveKnowledgeAuditProgress([])).toBeNull();
  });

  test('extract phase progresses by extracted document count, not by stage jump', () => {
    // 4 篇：0 篇提取完成 → 0%，仍在提取（哪怕已经过了 hashing/parsing）也按 0 计。
    const start = resolveKnowledgeAuditProgress([
      job(KnowledgeAuditStatus.Pending),
      job(KnowledgeAuditStatus.Hashing),
      job(KnowledgeAuditStatus.Parsing),
      job(KnowledgeAuditStatus.Extracting),
    ]);
    expect(start).toEqual({ percent: 0, phase: KnowledgeAuditPhase.Extract, done: 0, total: 4 });

    // 1/4 提取完成 → 12%（整条前半段 50% 的 1/4）。
    const quarter = resolveKnowledgeAuditProgress([
      job(KnowledgeAuditStatus.Extracted),
      job(KnowledgeAuditStatus.Extracting),
      job(KnowledgeAuditStatus.Extracting),
      job(KnowledgeAuditStatus.Extracting),
    ]);
    expect(quarter).toEqual({ percent: 13, phase: KnowledgeAuditPhase.Extract, done: 1, total: 4 });
  });

  test('sits at 50% once extraction is done, then fills to 100% by arbitrated docs', () => {
    // 全部提取完成、尚未比较完成 → 50%。
    const gate = resolveKnowledgeAuditProgress([
      job(KnowledgeAuditStatus.Extracted),
      job(KnowledgeAuditStatus.Extracted),
      job(KnowledgeAuditStatus.Extracted),
      job(KnowledgeAuditStatus.Extracted),
    ]);
    expect(gate).toEqual({ percent: 50, phase: KnowledgeAuditPhase.Arbitrate, done: 0, total: 4 });

    // 2/4 仲裁完成 → 75%。
    const halfway = resolveKnowledgeAuditProgress([
      job(KnowledgeAuditStatus.ReadyForSelection),
      job(KnowledgeAuditStatus.AwaitingReview),
      job(KnowledgeAuditStatus.Comparing),
      job(KnowledgeAuditStatus.Comparing),
    ]);
    expect(halfway).toEqual({ percent: 75, phase: KnowledgeAuditPhase.Arbitrate, done: 2, total: 4 });
  });

  test('counts a failed document as finished so the bar can complete', () => {
    const progress = resolveKnowledgeAuditProgress([
      job(KnowledgeAuditStatus.ReadyForSelection),
      job(KnowledgeAuditStatus.Failed),
      job(KnowledgeAuditStatus.Comparing),
    ]);
    // 3 篇全部提取完成；仲裁完成 2/3 → 50 + 33/2 ≈ 67。
    expect(progress?.phase).toBe(KnowledgeAuditPhase.Arbitrate);
    expect(progress?.percent).toBe(83);
  });

  test('tracks the batch that is furthest along and ignores queued/pending batches', () => {
    const progress = resolveKnowledgeAuditProgress([
      // 排队中的另一个批次（全 Pending）。
      job(KnowledgeAuditStatus.Pending, { batchId: 'queued', jobId: 'q1' }),
      // 活动批次：1/2 提取完成。
      job(KnowledgeAuditStatus.Extracted, { batchId: 'active', jobId: 'a1' }),
      job(KnowledgeAuditStatus.Extracting, { batchId: 'active', jobId: 'a2' }),
    ]);
    expect(progress).toEqual({ percent: 25, phase: KnowledgeAuditPhase.Extract, done: 1, total: 2 });
  });
});
