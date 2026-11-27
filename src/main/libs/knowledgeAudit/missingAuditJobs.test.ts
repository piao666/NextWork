import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  type KnowledgeAuditChangedEvent,
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
  KnowledgeDecisionAction,
  KnowledgeJudgeRecommendation,
  KnowledgeRelationType,
  type LocalDocumentKnowledge,
} from '../../../shared/knowledgeAudit/constants';
import { KnowledgeAuditCoordinator, type KnowledgeAuditCoordinatorDeps } from './knowledgeAuditCoordinator';
import { KnowledgeAuditModelClient, type ModelJudgeInput, type ModelJudgeVerdict } from './knowledgeAuditModelClient';
import { type KnowledgeExtractor, RuleKnowledgeExtractor } from './knowledgeExtractor';
import { initializeKnowledgeAuditTables, KnowledgeAuditStore } from './localKnowledgeStore';

const ModelSide = { Left: 'left', Right: 'right' } as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

// Fail immediately if the fixture never reaches its intended suspension point.
function beforeBatchFinishes<T>(started: Promise<T>, running: Promise<void>): Promise<T> {
  return Promise.race([
    started,
    running.then(() => { throw new Error('Batch finished before reaching the deferred dependency'); }),
  ]);
}

describe('missing audit jobs during asynchronous processing', () => {
  let db: Database.Database;
  let store: KnowledgeAuditStore;
  let root: string;
  let changedEvents: KnowledgeAuditChangedEvent[];
  const ownerScope = 'missing-jobs-owner';

  const write = (name: string, content: string) => {
    const filePath = path.join(root, name);
    fs.writeFileSync(filePath, content);
    return filePath;
  };

  const makeCoordinator = (overrides: Partial<KnowledgeAuditCoordinatorDeps> = {}) =>
    new KnowledgeAuditCoordinator({
      store,
      getOwnerScope: () => ownerScope,
      getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb', autoConflictCheck: true }),
      uploadFileToKb: async () => ({ success: true, documentId: 'unused-cloud-document' }),
      notifyChanged: (event) => changedEvents.push(event),
      ...overrides,
    });

  const expectRemoved = (jobId: string) => {
    expect.soft(store.getJob(jobId)).toBeUndefined();
    expect.soft(store.listHistoryDocuments({ ownerScope }).filter((doc) => doc.fileId === jobId)).toEqual([]);
    expect.soft(store.listRelations({ ownerScope }).filter((relation) =>
      relation.jobId === jobId || relation.leftFileId === jobId || relation.rightFileId === jobId,
    )).toEqual([]);
    expect.soft(db.prepare('SELECT decision_id FROM knowledge_audit_actions WHERE job_id = ? OR file_id = ?')
      .all(jobId, jobId)).toEqual([]);
  };

  const expectNoReadyNotification = (jobId: string) => {
    expect.soft(changedEvents.filter((event) => event.jobId === jobId
      && (event.status === KnowledgeAuditStatus.ReadyForSelection
        || event.status === KnowledgeAuditStatus.AwaitingReview))).toEqual([]);
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'missing-audit-jobs-'));
    db = new Database(':memory:');
    initializeKnowledgeAuditTables(db);
    store = new KnowledgeAuditStore(db);
    changedEvents = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('pruning during extraction prevents late facts, job resurrection and ready notifications', async () => {
    const extracting = deferred<LocalDocumentKnowledge>();
    const releaseExtraction = deferred<void>();
    const rules = new RuleKnowledgeExtractor();
    const extractor: KnowledgeExtractor = {
      extract: async (request) => {
        const knowledge = await rules.extract(request);
        extracting.resolve(knowledge);
        await releaseExtraction.promise;
        return knowledge;
      },
    };
    const coordinator = makeCoordinator({ extractor });
    const source = write('extracting.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const { batchId, jobIds: [jobId] } = await coordinator.submitBatch({
      filePaths: [source], sourceType: KnowledgeAuditSourceType.Manual,
    });
    const running = coordinator.runBatch(batchId);

    try {
      const knowledge = await beforeBatchFinishes(extracting.promise, running);
      expect(knowledge.claims.length).toBeGreaterThan(0);
      expect(store.getJob(jobId)?.status).toBe(KnowledgeAuditStatus.Extracting);
      store.recordDecision({
        ownerScope, batchId, jobId, fileId: jobId, selected: false, action: KnowledgeDecisionAction.Excluded,
      });
      fs.unlinkSync(source);
      expect(coordinator.pruneMissingJobs(batchId)).toEqual(new Set([jobId]));
      expectRemoved(jobId);
    } finally {
      // Always drain the in-flight operation before closing SQLite, even on assertion failure.
      releaseExtraction.resolve(undefined);
      await running;
    }

    expectRemoved(jobId);
    expectNoReadyNotification(jobId);
    await coordinator.resumePendingJobs();
    await coordinator.runBatch(batchId);
    expectRemoved(jobId);
    expectNoReadyNotification(jobId);
  });

  test('missing uploaded sources retain their archived facts during subsequent comparisons', async () => {
    const coordinator = makeCoordinator();
    const source = write('uploaded.md', '# 水果\n\n苹果很好吃。');
    const first = await coordinator.submitBatch({ filePaths: [source], sourceType: KnowledgeAuditSourceType.Manual });
    await coordinator.runBatch(first.batchId);
    const jobId = first.jobIds[0];
    store.markUploaded(jobId, 'cloud-doc');
    store.markDocumentUploaded(jobId, 'cloud-doc');
    fs.unlinkSync(source);

    const next = await coordinator.submitBatch({
      filePaths: [write('new.md', '# 旅行\n\n这里记录出游的见闻。')], sourceType: KnowledgeAuditSourceType.Manual,
    });
    await coordinator.runBatch(next.batchId);
    expect(store.getJob(jobId)?.uploaded).toBe(true);
    expect(store.hasHistoryDocument(jobId, ownerScope)).toBe(true);
  });

  test.each([ModelSide.Left, ModelSide.Right])(
    'pruning the %s side during model judgement does not restore relations or block the surviving job',
    async (deletedSide) => {
      const judging = deferred<ModelJudgeInput>();
      const releaseJudgement = deferred<ModelJudgeVerdict>();
      const rules = new RuleKnowledgeExtractor();
      const extractor: KnowledgeExtractor = {
        extract: async (request) => {
          const knowledge = await rules.extract(request);
          // Distinct scopes produce a 0.8 rule verdict, guaranteeing a real model consultation
          // while retaining bilateral evidence for the delayed blocking verdict.
          return {
            ...knowledge,
            claims: knowledge.claims.map((claim) => ({ ...claim, scope: [request.document.fileName] })),
          };
        },
      };
      const modelClient = new KnowledgeAuditModelClient({ getModelConfig: () => null });
      const judgeRelation = vi.spyOn(modelClient, 'judgeRelation').mockImplementation((input) => {
        judging.resolve(input);
        return releaseJudgement.promise;
      });
      const coordinator = makeCoordinator({ extractor, modelClient });
      const sources = [
        write('timeout-a.md', '# 规范\n\n生产环境接口超时时间为30秒。'),
        write('timeout-b.md', '# 规范\n\n生产环境接口超时时间为60秒。'),
      ];
      const { batchId } = await coordinator.submitBatch({
        filePaths: sources, sourceType: KnowledgeAuditSourceType.Manual,
      });
      const running = coordinator.runBatch(batchId);
      let deletedJobId = '';
      let survivingJobId = '';

      try {
        const input = await beforeBatchFinishes(judging.promise, running);
        expect(input.left.evidenceTexts.length).toBeGreaterThan(0);
        expect(input.right.evidenceTexts.length).toBeGreaterThan(0);
        const jobs = store.listJobs({ ownerScope, batchId });
        // Discover the actual comparison direction rather than depending on SQLite tie ordering.
        const deleted = jobs.find((job) => job.fileName === input[deletedSide].fileName)!;
        const surviving = jobs.find((job) => job.jobId !== deleted.jobId)!;
        deletedJobId = deleted.jobId;
        survivingJobId = surviving.jobId;
        expect(store.listHistoryDocuments({ ownerScope })).toHaveLength(2);
        fs.unlinkSync(deleted.filePath);
        expect(coordinator.pruneMissingJobs()).toEqual(new Set([deletedJobId]));
        expectRemoved(deletedJobId);
      } finally {
        releaseJudgement.resolve({
          relationType: KnowledgeRelationType.Contradicts,
          confidence: 0.95,
          scopeOverlap: true,
          timeOverlap: 'yes',
          reason: 'Delayed verdict must be discarded when either source job was removed',
          recommendation: KnowledgeJudgeRecommendation.RequestConfirmation,
        });
        await running;
      }

      expectRemoved(deletedJobId);
      expectNoReadyNotification(deletedJobId);
      expect.soft(store.listRelations({ ownerScope, batchId })).toEqual([]);
      expect.soft(store.getJob(survivingJobId)?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
      expect.soft(store.listHistoryDocuments({ ownerScope }).map((doc) => doc.fileId)).toEqual([survivingJobId]);
      expect.soft(changedEvents).toContainEqual({
        jobId: survivingJobId, batchId, status: KnowledgeAuditStatus.ReadyForSelection,
      });
      // The mirrored comparison must not call the model again using the deleted peer's cached claims.
      expect.soft(judgeRelation).toHaveBeenCalledTimes(1);
    },
  );
});
