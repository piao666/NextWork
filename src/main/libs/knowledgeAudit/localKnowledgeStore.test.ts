import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  KnowledgeAuditStatus,
  KnowledgeConflictKeepChoice,
  KnowledgeDecisionAction,
  KnowledgeJudgeRecommendation,
  KnowledgeRelationType,
  type LocalDocumentKnowledge,
  type LocalKnowledgeClaim,
} from '../../../shared/knowledgeAudit/constants';
import { initializeKnowledgeAuditTables, KnowledgeAuditStore, type SaveRelationInput } from './localKnowledgeStore';

const claim = (overrides: Partial<LocalKnowledgeClaim> = {}): LocalKnowledgeClaim => ({
  claimId: 'claim-1',
  subject: '接口',
  predicate: '超时时间',
  value: 60,
  unit: '秒',
  scope: ['生产环境'],
  polarity: 'positive',
  evidence: [{ evidenceId: 'ev-1', fileId: 'f-1', text: '原文', evidenceType: 'body' }],
  confidence: 0.6,
  ...overrides,
});

const knowledge = (fileId: string): LocalDocumentKnowledge => ({
  fileId,
  summary: 'summary',
  keywords: ['接口'],
  entities: [],
  claims: [claim()],
  extractionMode: 'rules',
  extractionConfidence: 0.6,
  extractedAt: 1,
});

describe('KnowledgeAuditStore', () => {
  let db: Database.Database;
  let store: KnowledgeAuditStore;

  beforeEach(() => {
    db = new Database(':memory:');
    initializeKnowledgeAuditTables(db);
    initializeKnowledgeAuditTables(db); // 幂等
    store = new KnowledgeAuditStore(db);
  });

  afterEach(() => db.close());

  describe('jobs', () => {
    test('creates a job in pending status and reads it back', () => {
      const job = store.createJob({
        batchId: 'batch-1',
        ownerScope: 'user-a',
        tenantId: 'tenant-1',
        knowledgeBaseId: 'kb-1',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-1',
        sourceType: 'manual',
      });

      expect(job.status).toBe(KnowledgeAuditStatus.Pending);
      expect(job.selected).toBe(false);
      expect(job.uploaded).toBe(false);

      const fetched = store.getJob(job.jobId);
      expect(fetched?.fileName).toBe('spec.md');
      expect(fetched?.ownerScope).toBe('user-a');
    });

    test('clears local confirmation explicitly when releasing a reviewed job', () => {
      const job = store.createJob({
        batchId: 'batch', ownerScope: 'user-a', filePath: '/a.md', fileName: 'a.md', fileHash: 'hash', sourceType: 'manual',
      });
      store.updateJob(job.jobId, { status: KnowledgeAuditStatus.AwaitingReview });
      expect(store.getJob(job.jobId)?.localConfirmationRequired).toBe(true);
      store.updateJob(job.jobId, { status: KnowledgeAuditStatus.ReadyForSelection, localConfirmationRequired: false });
      expect(store.getJob(job.jobId)?.localConfirmationRequired).toBe(false);
    });

    test('updates job status and error info', () => {
      const job = store.createJob({
        batchId: 'batch-1',
        ownerScope: 'user-a',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-1',
        sourceType: 'manual',
      });

      store.updateJob(job.jobId, {
        status: KnowledgeAuditStatus.Failed,
        errorCode: 'parse_failed',
        errorMessage: 'boom',
      });

      const fetched = store.getJob(job.jobId);
      expect(fetched?.status).toBe(KnowledgeAuditStatus.Failed);
      expect(fetched?.errorCode).toBe('parse_failed');
    });

    test('lists jobs by batch and by owner scope only', () => {
      store.createJob({ batchId: 'b1', ownerScope: 'user-a', filePath: '/a.md', fileName: 'a.md', fileHash: 'h', sourceType: 'manual' });
      store.createJob({ batchId: 'b1', ownerScope: 'user-b', filePath: '/b.md', fileName: 'b.md', fileHash: 'h', sourceType: 'manual' });
      store.createJob({ batchId: 'b2', ownerScope: 'user-a', filePath: '/c.md', fileName: 'c.md', fileHash: 'h', sourceType: 'manual' });

      expect(store.listJobs({ ownerScope: 'user-a', batchId: 'b1' })).toHaveLength(1);
      expect(store.listJobs({ ownerScope: 'user-a' })).toHaveLength(2);
      expect(store.listJobs({ ownerScope: 'user-b' })).toHaveLength(1);
    });

    test('marks job uploaded with tianwen document id', () => {
      const job = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'h',
        sourceType: 'manual',
      });

      store.markUploaded(job.jobId, 'doc-1');

      const fetched = store.getJob(job.jobId);
      expect(fetched?.uploaded).toBe(true);
      expect(fetched?.tianwenDocumentId).toBe('doc-1');
      expect(fetched?.status).toBe(KnowledgeAuditStatus.Uploaded);
    });

    test('resetCloudBindings reverts uploaded jobs and clears the facts row binding', () => {
      const uploaded = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'hash-a',
        sourceType: 'manual',
      });
      const unrelated = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/b.md',
        fileName: 'b.md',
        fileHash: 'hash-b',
        sourceType: 'manual',
      });
      const otherScope = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-b',
        filePath: '/c.md',
        fileName: 'c.md',
        fileHash: 'hash-a',
        sourceType: 'manual',
      });
      store.markUploaded(uploaded.jobId, 'doc-1');
      store.markUploaded(unrelated.jobId, 'doc-other');
      store.markUploaded(otherScope.jobId, 'doc-1');
      store.saveLocalDocument({
        fileId: uploaded.jobId,
        ownerScope: 'user-a',
        tenantId: 'tenant-1',
        knowledgeBaseId: 'kb-1',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'hash-a',
        title: 'a',
        knowledge: knowledge(uploaded.jobId),
        uploaded: true,
        tianwenDocumentId: 'doc-1',
        uploadedFileHash: 'hash-a',
      });

      const affected = store.resetCloudBindings('user-a', 'doc-1');

      expect(affected.map((job) => job.jobId)).toEqual([uploaded.jobId]);
      const reverted = store.getJob(uploaded.jobId);
      expect(reverted?.uploaded).toBe(false);
      expect(reverted?.tianwenDocumentId).toBeUndefined();
      expect(reverted?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
      expect(reverted?.selected).toBe(true);
      // 解除绑定不迁移到其他云文档或其他账号。
      expect(store.getJob(unrelated.jobId)?.tianwenDocumentId).toBe('doc-other');
      expect(store.getJob(otherScope.jobId)?.tianwenDocumentId).toBe('doc-1');
      // 事实行只清云端三件套，检测事实（fileHash/claims）保留。
      const facts = store.findHistoryDocumentByPath('user-a', '/a.md');
      expect(facts?.uploaded).toBe(false);
      expect(facts?.tianwenDocumentId).toBeUndefined();
      expect(facts?.uploadedFileHash).toBeUndefined();
      expect(facts?.fileHash).toBe('hash-a');
      expect(facts?.knowledge.claims.length).toBe(1);
    });

    test('resetCloudBindings only clears the binding on dirty non-uploaded rows', () => {
      const dirty = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'hash-a',
        sourceType: 'manual',
      });
      // 非常规脏行：绑定了云文档但任务未处于 uploaded 终态。
      store.markUploaded(dirty.jobId, 'doc-1');
      store.updateJob(dirty.jobId, { status: KnowledgeAuditStatus.AwaitingReview });

      const affected = store.resetCloudBindings('user-a', 'doc-1');

      expect(affected.map((job) => job.jobId)).toEqual([dirty.jobId]);
      const reverted = store.getJob(dirty.jobId);
      expect(reverted?.uploaded).toBe(false);
      expect(reverted?.tianwenDocumentId).toBeUndefined();
      // 状态保持不变，不做无依据的转放行。
      expect(reverted?.status).toBe(KnowledgeAuditStatus.AwaitingReview);
    });

    test('resetCloudBindings returns empty and touches nothing for an unknown document id', () => {
      const job = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'hash-a',
        sourceType: 'manual',
      });
      store.markUploaded(job.jobId, 'doc-1');

      expect(store.resetCloudBindings('user-a', 'doc-missing')).toEqual([]);
      expect(store.getJob(job.jobId)?.tianwenDocumentId).toBe('doc-1');
    });

    test('restores resumable jobs after restart', () => {
      for (const status of [
        KnowledgeAuditStatus.Pending,
        KnowledgeAuditStatus.Hashing,
        KnowledgeAuditStatus.Parsing,
        KnowledgeAuditStatus.Extracting,
        KnowledgeAuditStatus.Comparing,
      ]) {
        const job = store.createJob({
          batchId: 'b1',
          ownerScope: 'user-a',
          filePath: '/a.md',
          fileName: 'a.md',
          fileHash: 'h',
          sourceType: 'manual',
        });
        store.updateJob(job.jobId, { status });
      }

      const resumable = store.listResumableJobs('user-a');
      expect(resumable).toHaveLength(5);
    });

    test('resumes jobs stuck in uploading status', () => {
      const job = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'h',
        sourceType: 'manual',
      });
      store.updateJob(job.jobId, { status: KnowledgeAuditStatus.Uploading });

      const resumable = store.listResumableJobs('user-a');
      expect(resumable).toHaveLength(1);
      expect(resumable[0].status).toBe(KnowledgeAuditStatus.Uploading);
    });
  });

  describe('history management', () => {
    beforeEach(() => {
      store.saveLocalDocument({
        fileId: 'f-1',
        ownerScope: 'user-a',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-1',
        knowledge: knowledge('f-1'),
        uploaded: true,
        tianwenDocumentId: 'doc-1',
      });
    });

    test('deleteHistoryDocument removes only within owner scope', () => {
      expect(store.deleteHistoryDocument('f-1', 'user-b')).toBe(false);
      expect(store.listHistoryDocuments({ ownerScope: 'user-a' })).toHaveLength(1);

      expect(store.deleteHistoryDocument('f-1', 'user-a')).toBe(true);
      expect(store.listHistoryDocuments({ ownerScope: 'user-a' })).toHaveLength(0);
      expect(store.deleteHistoryDocument('f-1', 'user-a')).toBe(false);
    });
    test('supersedeJobsByPath fails older active jobs for the same path', () => {
      const old1 = store.createJob({
        batchId: 'b1', ownerScope: 'user-a',
        filePath: '/docs/spec.md', fileName: 'spec.md', fileHash: 'h1', sourceType: 'agent_generated',
      });
      const old2 = store.createJob({
        batchId: 'b2', ownerScope: 'user-a',
        filePath: '/docs/spec.md', fileName: 'spec.md', fileHash: 'h1', sourceType: 'agent_generated',
      });
      const other = store.createJob({
        batchId: 'b3', ownerScope: 'user-a',
        filePath: '/docs/other.md', fileName: 'other.md', fileHash: 'h1', sourceType: 'agent_generated',
      });
      store.updateJob(old1.jobId, { status: KnowledgeAuditStatus.ReadyForSelection });
      store.updateJob(old2.jobId, { status: KnowledgeAuditStatus.AwaitingReview });
      const uploaded = store.createJob({
        batchId: 'b4', ownerScope: 'user-a',
        filePath: '/docs/spec.md', fileName: 'spec.md', fileHash: 'h1', sourceType: 'manual',
      });
      store.markUploaded(uploaded.jobId, 'doc-1');

      const superseded = store.supersedeJobsByPath('/docs/spec.md', 'user-a');

      expect(superseded).toBe(2);
      expect(store.getJob(old1.jobId)?.status).toBe(KnowledgeAuditStatus.Failed);
      expect(store.getJob(old1.jobId)?.errorCode).toBe('hash_changed');
      expect(store.getJob(old2.jobId)?.status).toBe(KnowledgeAuditStatus.Failed);
      // 其他路径与已上传任务不受影响。
      expect(store.getJob(other.jobId)?.status).toBe(KnowledgeAuditStatus.Pending);
      expect(store.getJob(uploaded.jobId)?.uploaded).toBe(true);
    });
  });

  describe('deleteJob (§11.2 从上传集合排除，保守对齐方案)', () => {
    test('removes job row, relations, local fact cache and owner-scoped decisions', () => {
      const job = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'h',
        sourceType: 'manual',
      });
      const other = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/b.md',
        fileName: 'b.md',
        fileHash: 'h2',
        sourceType: 'manual',
      });
      store.saveLocalDocument({
        fileId: job.jobId,
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'h',
        knowledge: knowledge(job.jobId),
      });
      store.saveRelation({
        relationId: 'rel-1',
        ownerScope: 'user-a',
        batchId: 'b1',
        jobId: job.jobId,
        leftFileId: job.jobId,
        rightFileId: other.jobId,
        rightIsHistory: false,
        relationType: KnowledgeRelationType.Contradicts,
        confidence: 0.9,
        subject: '接口',
        predicate: '超时时间',
        leftValue: '30秒',
        rightValue: '60秒',
        leftEvidence: [],
        rightEvidence: [],
        recommendation: 'request_confirmation',
      });

      for (const [ownerScope, jobId, fileId] of [
        ['user-a', job.jobId, job.jobId],
        ['user-a', other.jobId, job.jobId],
        ['user-a', other.jobId, other.jobId],
        ['user-b', job.jobId, job.jobId],
      ]) {
        store.recordDecision({ ownerScope, batchId: 'b1', jobId, fileId, selected: true, action: KnowledgeDecisionAction.KeepBoth });
      }

      expect(store.deleteJob(job.jobId, 'user-a')).toBe(true);
      expect(db.prepare('SELECT owner_scope, job_id, file_id FROM knowledge_audit_actions ORDER BY owner_scope').all()).toEqual([
        { owner_scope: 'user-a', job_id: other.jobId, file_id: other.jobId },
        { owner_scope: 'user-b', job_id: job.jobId, file_id: job.jobId },
      ]);
      expect(store.hasHistoryDocument(job.jobId, 'user-a')).toBe(false);
      expect(store.getJob(job.jobId)).toBeUndefined();
      expect(store.listRelations({ ownerScope: 'user-a', batchId: 'b1' })).toHaveLength(0);
      // 已删除文件的缓存不再保留：事实缓存随任务一并删除。
      expect(store.listHistoryDocuments({ ownerScope: 'user-a' })).toHaveLength(0);
      // 对侧任务不受影响。
      expect(store.getJob(other.jobId)?.fileName).toBe('b.md');
      // owner 隔离 + 不存在任务。
      expect(store.deleteJob(other.jobId, 'user-b')).toBe(false);
      expect(store.deleteJob('nope', 'user-a')).toBe(false);
    });

    test('deleteHistoryDocument still removes a standalone cache row', () => {
      const job = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'h',
        sourceType: 'manual',
      });
      store.saveLocalDocument({
        fileId: job.jobId,
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'h',
        knowledge: knowledge(job.jobId),
      });

      expect(store.listHistoryDocuments({ ownerScope: 'user-a' })).toHaveLength(1);

      store.deleteHistoryDocument(job.jobId, 'user-a');
      expect(store.listHistoryDocuments({ ownerScope: 'user-a' })).toHaveLength(0);
    });
  });

  describe('local documents cache', () => {
    test('upserts history document by file id and queries by scope', () => {
      store.saveLocalDocument({
        fileId: 'f-1',
        ownerScope: 'user-a',
        tenantId: 'tenant-1',
        knowledgeBaseId: 'kb-1',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-1',
        fileMtimeMs: 1000,
        knowledge: knowledge('f-1'),
        uploaded: false,
      });

      const docs = store.listHistoryDocuments({ ownerScope: 'user-a', tenantId: 'tenant-1', knowledgeBaseId: 'kb-1' });
      expect(docs).toHaveLength(1);
      expect(docs[0].knowledge.claims[0].predicate).toBe('超时时间');

      // 跨 owner 不共享。
      expect(store.listHistoryDocuments({ ownerScope: 'user-b', tenantId: 'tenant-1', knowledgeBaseId: 'kb-1' })).toHaveLength(0);
      // 跨租户隔离。
      expect(store.listHistoryDocuments({ ownerScope: 'user-a', tenantId: 'tenant-2', knowledgeBaseId: 'kb-1' })).toHaveLength(0);
    });

    test('same hash at same path updates instead of duplicating', () => {
      for (let i = 0; i < 2; i += 1) {
        store.saveLocalDocument({
          fileId: 'f-1',
          ownerScope: 'user-a',
          filePath: '/docs/spec.md',
          fileName: 'spec.md',
          fileHash: 'hash-1',
          fileMtimeMs: 1000 + i,
          knowledge: knowledge('f-1'),
          uploaded: false,
        });
      }

      expect(store.listHistoryDocuments({ ownerScope: 'user-a' })).toHaveLength(1);
    });

    test('hash change invalidates prior cache entry', () => {
      store.saveLocalDocument({
        fileId: 'f-1',
        ownerScope: 'user-a',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-old',
        fileMtimeMs: 1000,
        knowledge: knowledge('f-1'),
        uploaded: false,
      });
      store.saveLocalDocument({
        fileId: 'f-2',
        ownerScope: 'user-a',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-new',
        fileMtimeMs: 2000,
        knowledge: knowledge('f-2'),
        uploaded: false,
      });

      const docs = store.listHistoryDocuments({ ownerScope: 'user-a' });
      // 同一路径新哈希取代旧哈希。
      expect(docs.filter((d) => d.filePath === '/docs/spec.md')).toHaveLength(1);
      expect(docs.find((d) => d.filePath === '/docs/spec.md')?.fileHash).toBe('hash-new');
    });

    test('same-path duplicate submissions leave only the newest cache row', () => {
      // 同一路径不同任务、同内容重复提交：即便行键（任务 id）不同，
      // 同一路径也只保留最新一条，不再按份数参与比较。
      store.saveLocalDocument({
        fileId: 'f-1',
        ownerScope: 'user-a',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-1',
        fileMtimeMs: 1000,
        knowledge: knowledge('f-1'),
        uploaded: false,
      });
      store.saveLocalDocument({
        fileId: 'f-2',
        ownerScope: 'user-a',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-1',
        fileMtimeMs: 2000,
        knowledge: knowledge('f-2'),
        uploaded: false,
      });

      const docs = store.listHistoryDocuments({ ownerScope: 'user-a' });
      expect(docs).toHaveLength(1);
      expect(docs[0].fileId).toBe('f-2');
    });

    test('markAdmitted retires duplicate cache rows of the same document', () => {
      const doc = store.createJob({
        batchId: 'b1', ownerScope: 'user-a', filePath: '/docs/spec.md',
        fileName: 'spec.md', fileHash: 'hash-1', sourceType: 'manual',
      });
      store.saveLocalDocument({
        fileId: doc.jobId,
        ownerScope: 'user-a',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-1',
        knowledge: knowledge(doc.jobId),
      });
      // 旧版本遗留：同内容、不同路径的一行（换路径复投的重复副本）。
      store.saveLocalDocument({
        fileId: 'copy-row',
        ownerScope: 'user-a',
        filePath: '/docs/spec-copy.md',
        fileName: 'spec-copy.md',
        fileHash: 'hash-1',
        knowledge: knowledge('copy-row'),
      });
      expect(store.listHistoryDocuments({ ownerScope: 'user-a' })).toHaveLength(2);

      store.markAdmitted(doc.jobId, 'lib-1');

      // 入库后这份文档的事实缓存是唯一权威来源：**同路径**的历史多行一并失效。
      // 内容相同但路径不同的是另一份独立文档（用户可以选择都保留），不在这里合并。
      const remaining = store.listHistoryDocuments({ ownerScope: 'user-a' });
      expect(remaining.map((row) => row.fileId).sort()).toEqual([doc.jobId, 'copy-row'].sort());
      expect(store.findHistoryDocumentByPath('user-a', '/docs/spec.md')?.fileId).toBe(doc.jobId);
      expect(store.findHistoryDocumentByPath('user-a', '/docs/spec-copy.md')?.fileId).toBe('copy-row');
    });

    test('finds history document by owner scope and file hash', () => {
      store.saveLocalDocument({
        fileId: 'f-1',
        ownerScope: 'user-a',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-1',
        knowledge: knowledge('f-1'),
        uploaded: false,
      });

      const found = store.findHistoryDocumentByHash('user-a', 'hash-1');
      expect(found?.fileId).toBe('f-1');
      expect(found?.ownerScope).toBe('user-a');
      expect(found?.knowledge.claims[0].claimId).toBe('claim-1');
    });

    test('hash lookup is isolated per owner scope', () => {
      store.saveLocalDocument({
        fileId: 'f-1',
        ownerScope: 'user-a',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-1',
        knowledge: knowledge('f-1'),
        uploaded: false,
      });

      expect(store.findHistoryDocumentByHash('user-b', 'hash-1')).toBeUndefined();
    });

    test('hash lookup misses for a different hash', () => {
      store.saveLocalDocument({
        fileId: 'f-1',
        ownerScope: 'user-a',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-1',
        knowledge: knowledge('f-1'),
        uploaded: false,
      });

      expect(store.findHistoryDocumentByHash('user-a', 'hash-other')).toBeUndefined();
    });

    test('finds the history row by exact path, owner-scoped', () => {
      store.saveLocalDocument({
        fileId: 'f-1',
        ownerScope: 'user-a',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-1',
        knowledge: knowledge('f-1'),
      });
      store.saveLocalDocument({
        fileId: 'f-2',
        ownerScope: 'user-a',
        filePath: '/docs/other.md',
        fileName: 'other.md',
        fileHash: 'hash-2',
        knowledge: knowledge('f-2'),
      });

      expect(store.findHistoryDocumentByPath('user-a', '/docs/spec.md')?.fileId).toBe('f-1');
      expect(store.findHistoryDocumentByPath('user-a', '/docs/other.md')?.fileId).toBe('f-2');
      expect(store.findHistoryDocumentByPath('user-a', '/docs/missing.md')).toBeUndefined();
      expect(store.findHistoryDocumentByPath('user-b', '/docs/spec.md')).toBeUndefined();
    });

    test('markDocumentUploaded records the uploaded hash and keeps it when a later mark omits it', () => {
      store.saveLocalDocument({
        fileId: 'f-1',
        ownerScope: 'user-a',
        filePath: '/docs/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-uploaded',
        knowledge: knowledge('f-1'),
      });

      store.markDocumentUploaded('f-1', 'cloud-1', 'hash-uploaded');
      let row = store.findHistoryDocumentByPath('user-a', '/docs/spec.md');
      expect(row?.uploaded).toBe(true);
      expect(row?.tianwenDocumentId).toBe('cloud-1');
      expect(row?.uploadedFileHash).toBe('hash-uploaded');

      // 缺省不覆盖：保留既有上传哈希。
      store.markDocumentUploaded('f-1', 'cloud-2');
      row = store.findHistoryDocumentByPath('user-a', '/docs/spec.md');
      expect(row?.tianwenDocumentId).toBe('cloud-2');
      expect(row?.uploadedFileHash).toBe('hash-uploaded');
    });

    test('refresh carrying upload state keeps the uploaded hash; a reverted hash clears staleness', () => {
      store.saveLocalDocument({
        fileId: 'f-1',
        ownerScope: 'user-a',
        filePath: '/library/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-v1',
        knowledge: knowledge('f-1'),
        uploaded: true,
        tianwenDocumentId: 'cloud-1',
      });
      store.markDocumentUploaded('f-1', 'cloud-1', 'hash-v1');

      // 事实刷新：新内容哈希 + 结转云端状态与上传哈希。
      store.saveLocalDocument({
        fileId: 'f-refresh',
        ownerScope: 'user-a',
        filePath: '/library/spec.md',
        fileName: 'spec.md',
        fileHash: 'hash-v2',
        knowledge: knowledge('f-refresh'),
        uploaded: true,
        tianwenDocumentId: 'cloud-1',
        uploadedFileHash: 'hash-v1',
      });
      const fresh = store.findHistoryDocumentByPath('user-a', '/library/spec.md');
      expect(fresh?.fileHash).toBe('hash-v2');
      expect(fresh?.uploadedFileHash).toBe('hash-v1');
      expect(store.listHistoryDocuments({ ownerScope: 'user-a' })).toHaveLength(1);
    });

    test('deleteHistoryFootprints removes relations and decisions referencing the old cache rows', () => {
      const relation: SaveRelationInput = {
        relationId: 'rel-old', ownerScope: 'user-a', batchId: 'b1', jobId: 'job-1',
        leftFileId: 'job-1', rightFileId: 'f-old', rightIsHistory: true,
        relationType: KnowledgeRelationType.Contradicts, confidence: 0.9,
        subject: '接口', predicate: '超时时间', leftValue: '60', rightValue: '90',
        recommendation: KnowledgeJudgeRecommendation.RequestConfirmation,
        leftEvidence: [], rightEvidence: [],
      };
      store.saveRelation(relation);
      store.recordDecision({
        ownerScope: 'user-a', batchId: 'b1', jobId: 'job-1', fileId: 'f-old',
        selected: false, action: KnowledgeDecisionAction.Approved,
      });

      store.deleteHistoryFootprints(['f-old'], 'user-a');

      expect(store.getRelation('rel-old')).toBeUndefined();
      expect(store.listRelations({ ownerScope: 'user-a' })).toHaveLength(0);
      const persisted = db.prepare('SELECT COUNT(*) AS count FROM knowledge_audit_actions WHERE file_id = ?').get('f-old') as { count: number };
      expect(persisted.count).toBe(0);
      // 不相关的 file_id 不受影响（owner 隔离内）。
      store.saveRelation({ ...relation, relationId: 'rel-keep', rightFileId: 'f-other' });
      store.deleteHistoryFootprints(['f-old'], 'user-a');
      expect(store.getRelation('rel-keep', 'user-a')).toBeDefined();
    });
  });

  describe('relations and decisions', () => {
    test('persists typed choices and freezes their reviewed direction on mirrored re-save', () => {
      const base: SaveRelationInput = {
        relationId: 'typed', ownerScope: 'user-a', batchId: 'b1', jobId: 'left',
        leftFileId: 'left', rightFileId: 'right', rightIsHistory: true,
        relationType: KnowledgeRelationType.Contradicts, confidence: 0.9,
        subject: 'subject', predicate: 'predicate', leftValue: 'A', rightValue: 'B',
        leftEvidence: [], rightEvidence: [], recommendation: KnowledgeJudgeRecommendation.RequestConfirmation,
      };
      store.saveRelation(base);
      store.resolveRelation(base.relationId, KnowledgeDecisionAction.Approved, 'Keep A', KnowledgeConflictKeepChoice.A);
      const before = store.getRelation(base.relationId, 'user-a');
      expect(before?.keepChoice).toBe(KnowledgeConflictKeepChoice.A);
      expect(store.getRelation(base.relationId, 'user-b')).toBeUndefined();
      expect(new KnowledgeAuditStore(db).listRelations({ ownerScope: 'user-a' })[0].keepChoice).toBe(KnowledgeConflictKeepChoice.A);
      store.saveRelation({ ...base, leftFileId: 'right', rightFileId: 'left', leftValue: 'B', rightValue: 'A' });
      expect(store.getRelation(base.relationId)).toEqual(before);
    });

    test('saves relations and resolves them', () => {
      const job = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'h',
        sourceType: 'manual',
      });

      store.saveRelation({
        relationId: 'rel-1',
        ownerScope: 'user-a',
        tenantId: 'tenant-1',
        knowledgeBaseId: 'kb-1',
        batchId: 'b1',
        jobId: job.jobId,
        leftFileId: 'f-new',
        rightFileId: 'f-old',
        rightIsHistory: true,
        relationType: KnowledgeRelationType.Contradicts,
        confidence: 0.9,
        subject: '接口',
        predicate: '超时时间',
        leftValue: '30秒',
        rightValue: '60秒',
        leftEvidence: [],
        rightEvidence: [],
        recommendation: 'request_confirmation',
      });

      const unresolved = store.listUnresolvedRelations({ ownerScope: 'user-a', batchId: 'b1' });
      expect(unresolved).toHaveLength(1);
      expect(unresolved[0].jobId).toBe(job.jobId);

      store.resolveRelation('rel-1', 'supersedes_old', '用户确认新版本');

      expect(store.listUnresolvedRelations({ ownerScope: 'user-a', batchId: 'b1' })).toHaveLength(0);
      const all = store.listRelations({ ownerScope: 'user-a', batchId: 'b1' });
      expect(all[0].resolvedAction).toBe('supersedes_old');
    });

    test('saveRelation is idempotent on relation id', () => {
      const job = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'h',
        sourceType: 'manual',
      });
      const base = {
        relationId: 'rel-1',
        ownerScope: 'user-a',
        batchId: 'b1',
        jobId: job.jobId,
        leftFileId: 'f-new',
        rightFileId: 'f-old',
        rightIsHistory: false,
        relationType: KnowledgeRelationType.Contradicts as const,
        confidence: 0.9,
        subject: '接口',
        predicate: '超时时间',
        leftValue: '30秒',
        rightValue: '60秒',
        leftEvidence: [],
        rightEvidence: [],
        recommendation: 'request_confirmation' as const,
      };

      store.saveRelation(base);
      store.saveRelation({ ...base, confidence: 0.5 });

      const all = store.listRelations({ ownerScope: 'user-a', batchId: 'b1' });
      expect(all).toHaveLength(1);
      expect(all[0].confidence).toBe(0.5);
    });

    test('mirrored upserts keep identities, values and evidence in the same direction', () => {
      const [left, right] = ['v1.md', 'v2.md'].map((fileName) => store.createJob({
        batchId: 'b1', ownerScope: 'user-a', filePath: `/docs/${fileName}`,
        fileName, fileHash: fileName, sourceType: 'manual',
      }));
      const forward: SaveRelationInput = {
        relationId: 'mirrored', ownerScope: 'user-a', batchId: 'b1',
        jobId: left.jobId, leftFileId: left.jobId, rightFileId: right.jobId,
        rightIsHistory: false, rightFileName: right.fileName,
        relationType: KnowledgeRelationType.Contradicts, confidence: 0.9,
        subject: '接口', predicate: '超时时间', leftValue: '30秒', rightValue: '60秒',
        leftEvidence: [{ text: 'v1: 30秒' }], rightEvidence: [{ text: 'v2: 60秒' }],
        recommendation: KnowledgeJudgeRecommendation.RequestConfirmation,
      };
      const reverse: SaveRelationInput = {
        ...forward, jobId: right.jobId, leftFileId: right.jobId, rightFileId: left.jobId,
        rightFileName: left.fileName, leftValue: forward.rightValue, rightValue: forward.leftValue,
        leftEvidence: forward.rightEvidence, rightEvidence: forward.leftEvidence,
      };

      store.saveRelation(forward);
      store.saveRelation(reverse);

      expect(store.listRelations({ ownerScope: 'user-a', batchId: 'b1' })).toHaveLength(1);
      expect(store.getRelation(forward.relationId)).toMatchObject({
        jobId: right.jobId, leftFileId: right.jobId, rightFileId: left.jobId,
        rightIsHistory: false, rightFileName: 'v1.md', leftValue: '60秒', rightValue: '30秒',
        leftEvidence: [{ text: 'v2: 60秒' }], rightEvidence: [{ text: 'v1: 30秒' }],
      });
      expect(store.listRelations({ ownerScope: 'user-a', jobId: left.jobId })).toHaveLength(0);
      expect(store.listRelations({ ownerScope: 'user-a', jobId: right.jobId })).toHaveLength(1);

      store.resolveRelation(forward.relationId, KnowledgeDecisionAction.KeepBoth, 'Reviewed');
      const resolution = db.prepare(`SELECT resolved, resolved_action, resolved_comment, resolved_at
        FROM knowledge_audit_relations WHERE relation_id = ?`).get(forward.relationId);
      store.saveRelation({ ...forward, rightIsHistory: true });
      expect(store.getRelation(forward.relationId)).toMatchObject({
        jobId: left.jobId, leftFileId: left.jobId, rightFileId: right.jobId,
        rightIsHistory: true, rightFileName: right.fileName,
        leftValue: forward.leftValue, rightValue: forward.rightValue,
        leftEvidence: forward.leftEvidence, rightEvidence: forward.rightEvidence,
      });
      expect(db.prepare(`SELECT resolved, resolved_action, resolved_comment, resolved_at
        FROM knowledge_audit_relations WHERE relation_id = ?`).get(forward.relationId)).toEqual(resolution);
    });

    test('saveRelation preserves user resolution on re-save (restart-safe)', () => {
      const job = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'h',
        sourceType: 'manual',
      });
      const base = {
        relationId: 'rel-1',
        ownerScope: 'user-a',
        batchId: 'b1',
        jobId: job.jobId,
        leftFileId: 'f-new',
        rightFileId: 'f-old',
        rightIsHistory: false,
        relationType: KnowledgeRelationType.Contradicts as const,
        confidence: 0.9,
        subject: '接口',
        predicate: '超时时间',
        leftValue: '30秒',
        rightValue: '60秒',
        leftEvidence: [],
        rightEvidence: [],
        recommendation: 'request_confirmation' as const,
      };

      store.saveRelation(base);
      store.resolveRelation('rel-1', 'supersedes_old', '用户确认');
      store.saveRelation({ ...base, confidence: 0.5 });

      const all = store.listRelations({ ownerScope: 'user-a', batchId: 'b1' });
      expect(all[0].confidence).toBe(0.5);
      expect(all[0].resolved).toBe(true);
      expect(all[0].resolvedAction).toBe('supersedes_old');
    });

    test('selection persists per job', () => {
      const job = store.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'h',
        sourceType: 'manual',
      });

      store.setSelection(job.jobId, true);

      expect(store.getJob(job.jobId)?.selected).toBe(true);
    });
  });
});

describe('initializeKnowledgeAuditTables', () => {
  test('adds nullable keep_choice without inferring legacy intent and preserves it across initialization', () => {
    const db = new Database(':memory:');
    try {
      initializeKnowledgeAuditTables(db);
      db.exec('ALTER TABLE knowledge_audit_relations DROP COLUMN keep_choice');
      db.prepare(`INSERT INTO knowledge_audit_relations (
        relation_id, owner_scope, batch_id, job_id, left_file_id, relation_type,
        confidence, subject, predicate, resolved, resolved_action, created_at, updated_at
      ) VALUES ('legacy', 'owner', 'batch', 'job', 'job', ?, 0.9, 'subject', 'predicate', 1, ?, 1, 1)`)
        .run(KnowledgeRelationType.Contradicts, KnowledgeDecisionAction.KeepBoth);
      initializeKnowledgeAuditTables(db);
      const store = new KnowledgeAuditStore(db);
      expect(store.getRelation('legacy')).toMatchObject({ resolved: true, keepChoice: undefined });
      expect(db.prepare('SELECT keep_choice FROM knowledge_audit_relations').get()).toEqual({ keep_choice: null });
      store.resolveRelation('legacy', KnowledgeDecisionAction.KeepBoth, undefined, KnowledgeConflictKeepChoice.Both);
      initializeKnowledgeAuditTables(db);
      expect(store.getRelation('legacy')?.keepChoice).toBe(KnowledgeConflictKeepChoice.Both);
    } finally {
      db.close();
    }
  });

  test.each([
    { label: 'reversed unresolved relation', repair: true },
    { label: 'valid relation', rightFileName: 'v2.md' },
    { label: 'same-name documents', rightJobName: 'v1.md' },
    { label: 'resolved relation', resolved: 1 },
    { label: 'history relation', rightIsHistory: 1 },
    { label: 'different owner', rightOwner: 'user-b' },
    { label: 'different batch', rightBatch: 'b2' },
    { label: 'different tenant', rightTenant: 'tenant-2' },
    { label: 'different knowledge base', rightKnowledgeBase: 'kb-2' },
    { label: 'unrelated owning job', jobId: 'unrelated-job' },
    { label: 'missing right job', rightFileId: 'missing-job' },
    { label: 'unknown filename', rightFileName: 'unknown.md' },
    { label: 'missing filename', rightFileName: null },
  ])('repairs only the unambiguous reverse signature: $label', (scenario) => {
    const legacy = new Database(':memory:');
    try {
      initializeKnowledgeAuditTables(legacy);
      const insertJob = legacy.prepare(`INSERT INTO knowledge_audit_jobs (
        id, batch_id, owner_scope, tenant_id, knowledge_base_id, file_path,
        file_name, file_hash, source_type, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 2)`);
      insertJob.run('left-job', 'b1', 'user-a', null, null, '/v1.md', 'v1.md', 'h1',
        'manual', KnowledgeAuditStatus.AwaitingReview);
      insertJob.run('right-job', scenario.rightBatch ?? 'b1', scenario.rightOwner ?? 'user-a',
        scenario.rightTenant ?? null, scenario.rightKnowledgeBase ?? null,
        '/v2.md', scenario.rightJobName ?? 'v2.md', 'h2', 'manual', KnowledgeAuditStatus.AwaitingReview);
      // Seed the legacy bug directly: IDs still point forward, but payload points backward.
      legacy.prepare(`INSERT INTO knowledge_audit_relations (
        relation_id, owner_scope, batch_id, job_id, left_file_id, right_file_id,
        right_is_history, right_file_name, relation_type, confidence, subject, predicate,
        left_value, right_value, recommendation, left_evidence_json, right_evidence_json,
        resolved, resolved_action, resolved_comment, resolved_at, created_at, updated_at
      ) VALUES ('legacy', 'user-a', 'b1', ?, 'left-job', ?, ?, ?, ?, 0.9, '接口', '超时时间',
        '60秒', '30秒', ?, ?, ?, ?, ?, ?, ?, 1, 2)`).run(
        scenario.jobId ?? 'left-job', scenario.rightFileId ?? 'right-job', scenario.rightIsHistory ?? 0,
        scenario.rightFileName === undefined ? 'v1.md' : scenario.rightFileName,
        KnowledgeRelationType.Contradicts, KnowledgeJudgeRecommendation.RequestConfirmation,
        JSON.stringify([{ text: 'v2: 60秒' }]), JSON.stringify([{ text: 'v1: 30秒' }]),
        scenario.resolved ?? 0, scenario.resolved ? KnowledgeDecisionAction.KeepBoth : null,
        scenario.resolved ? 'Reviewed' : null, scenario.resolved ? 2 : null,
      );
      const before = legacy.prepare('SELECT * FROM knowledge_audit_relations').get() as Record<string, unknown>;
      const jobsBefore = legacy.prepare('SELECT * FROM knowledge_audit_jobs ORDER BY id').all();

      initializeKnowledgeAuditTables(legacy);

      const after = legacy.prepare('SELECT * FROM knowledge_audit_relations').get();
      expect(after).toEqual(scenario.repair ? {
        ...before, job_id: 'right-job', left_file_id: 'right-job', right_file_id: 'left-job',
      } : before);
      expect(legacy.prepare('SELECT * FROM knowledge_audit_jobs ORDER BY id').all()).toEqual(jobsBefore);

      initializeKnowledgeAuditTables(legacy);
      expect(legacy.prepare('SELECT * FROM knowledge_audit_relations').get()).toEqual(after);
    } finally {
      legacy.close();
    }
  });

  test('adds detection_truncated to a legacy knowledge_audit_jobs table', () => {
    const legacy = new Database(':memory:');
    try {
      legacy.exec(`
        CREATE TABLE knowledge_audit_jobs (
          id TEXT PRIMARY KEY,
          batch_id TEXT NOT NULL,
          owner_scope TEXT NOT NULL,
          tenant_id TEXT,
          knowledge_base_id TEXT,
          file_path TEXT NOT NULL,
          file_name TEXT NOT NULL,
          file_hash TEXT NOT NULL,
          file_mtime_ms INTEGER,
          source_type TEXT NOT NULL,
          status TEXT NOT NULL,
          selected INTEGER NOT NULL DEFAULT 0,
          uploaded INTEGER NOT NULL DEFAULT 0,
          tianwen_document_id TEXT,
          parse_coverage REAL,
          parser_version TEXT,
          error_code TEXT,
          error_message TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);

      initializeKnowledgeAuditTables(legacy);

      const columns = legacy.pragma('table_info(knowledge_audit_jobs)') as Array<{ name: string }>;
      expect(columns.some((column) => column.name === 'detection_truncated')).toBe(true);

      const legacyStore = new KnowledgeAuditStore(legacy);
      const job = legacyStore.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'h',
        sourceType: 'manual',
      });
      legacyStore.updateJob(job.jobId, { detectionTruncated: true });
      expect(legacyStore.getJob(job.jobId)?.detectionTruncated).toBe(true);
    } finally {
      legacy.close();
    }
  });

  test('is idempotent when detection_truncated already exists', () => {
    const fresh = new Database(':memory:');
    try {
      initializeKnowledgeAuditTables(fresh);
      initializeKnowledgeAuditTables(fresh);

      const freshStore = new KnowledgeAuditStore(fresh);
      const job = freshStore.createJob({
        batchId: 'b1',
        ownerScope: 'user-a',
        filePath: '/a.md',
        fileName: 'a.md',
        fileHash: 'h',
        sourceType: 'manual',
      });
      freshStore.updateJob(job.jobId, { detectionTruncated: true });
      expect(freshStore.getJob(job.jobId)?.detectionTruncated).toBe(true);
    } finally {
      fresh.close();
    }
  });
});
