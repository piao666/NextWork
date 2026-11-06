import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  KnowledgeAuditStatus,
  KnowledgeRelationType,
  type LocalDocumentKnowledge,
  type LocalKnowledgeClaim,
} from '../../../shared/knowledgeAudit/constants';
import { initializeKnowledgeAuditTables, KnowledgeAuditStore } from './localKnowledgeStore';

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

    test('listHistorySummaries returns claims counts and upload state', () => {
      const summaries = store.listHistorySummaries('user-a');
      expect(summaries).toHaveLength(1);
      expect(summaries[0].fileId).toBe('f-1');
      expect(summaries[0].fileName).toBe('spec.md');
      expect(summaries[0].claimsCount).toBe(1);
      expect(summaries[0].uploaded).toBe(true);
      expect(summaries[0].tianwenDocumentId).toBe('doc-1');
      expect(summaries[0].updatedAt).toBeGreaterThan(0);
    });

    test('deleteHistoryDocument removes only within owner scope', () => {
      expect(store.deleteHistoryDocument('f-1', 'user-b')).toBe(false);
      expect(store.listHistorySummaries('user-a')).toHaveLength(1);

      expect(store.deleteHistoryDocument('f-1', 'user-a')).toBe(true);
      expect(store.listHistorySummaries('user-a')).toHaveLength(0);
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
    test('removes job row and relations but KEEPS history facts (§18 保留历史事实)', () => {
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

      expect(store.deleteJob(job.jobId, 'user-a')).toBe(true);
      expect(store.getJob(job.jobId)).toBeUndefined();
      expect(store.listRelations({ ownerScope: 'user-a', batchId: 'b1' })).toHaveLength(0);
      // §18：本地文件已删除 → 保留历史事实（继续参与比较），标注 fileMissing。
      const history = store.listHistoryDocuments({ ownerScope: 'user-a' });
      expect(history).toHaveLength(1);
      expect(history[0].fileId).toBe(job.jobId);
      expect(history[0].fileMissing).toBe(true);
      // 对侧任务不受影响。
      expect(store.getJob(other.jobId)?.fileName).toBe('b.md');
      // owner 隔离 + 不存在任务。
      expect(store.deleteJob(other.jobId, 'user-b')).toBe(false);
      expect(store.deleteJob('nope', 'user-a')).toBe(false);
    });

    test('deleteHistoryDocument remains the only path that removes facts', () => {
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

      store.deleteJob(job.jobId, 'user-a');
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
  });

  describe('relations and decisions', () => {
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
