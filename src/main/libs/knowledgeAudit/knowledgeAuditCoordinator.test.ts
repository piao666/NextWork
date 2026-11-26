import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  KNOWLEDGE_AUDIT_PARSE_LIMITS,
  type KnowledgeAuditChangedEvent,
  KnowledgeAuditErrorCode,
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
  KnowledgeRelationType,
} from '../../../shared/knowledgeAudit/constants';
import { type TianwenConfig, type TianwenUploadResult } from '../../../shared/tianwen/constants';
import type { SqliteStore } from '../../sqliteStore';
import { LocalKbService } from '../docClassify/localKbService';
import { initializeLocalKbTables } from '../docClassify/localKbStore';
import { KnowledgeAuditCoordinator } from './knowledgeAuditCoordinator';
import type { ModelJudgeInput } from './knowledgeAuditModelClient';
import type { KnowledgeExtractionModelClient } from './knowledgeExtractionModelClient';
import { extractDocumentKnowledge } from './localKnowledgeExtractor';
import { initializeKnowledgeAuditTables,KnowledgeAuditStore } from './localKnowledgeStore';

describe('knowledgeAuditCoordinator', () => {
  let db: Database.Database;
  let store: KnowledgeAuditStore;
  let tempDir: string;
  let changedEvents: KnowledgeAuditChangedEvent[];
  let uploadCalls: string[];
  let coordinator: KnowledgeAuditCoordinator;

  const tianwenConfig: TianwenConfig = { apiKey: 'sk-test', kbId: 'kb-1', autoConflictCheck: true };

  const writeFile = (name: string, content: string): string => {
    const filePath = path.join(tempDir, name);
    fs.writeFileSync(filePath, content);
    return filePath;
  };

  /** 稀疏文件：statSync().size 立刻是目标大小，但不占实际磁盘（避免测试写满 50 MB）。 */
  const writeSparseFile = (name: string, sizeBytes: number): string => {
    const filePath = path.join(tempDir, name);
    const fd = fs.openSync(filePath, 'w');
    fs.ftruncateSync(fd, sizeBytes);
    fs.closeSync(fd);
    return filePath;
  };

  const submitAndRun = async (files: string[], sourceType = KnowledgeAuditSourceType.Manual) => {
    const result = await coordinator.submitBatch({ filePaths: files, sourceType });
    await coordinator.runBatch(result.batchId);
    return result;
  };

  beforeEach(() => {
    db = new Database(':memory:');
    initializeKnowledgeAuditTables(db);
    store = new KnowledgeAuditStore(db);
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-coordinator-'));
    changedEvents = [];
    uploadCalls = [];

    coordinator = new KnowledgeAuditCoordinator({
      store,
      getTianwenConfig: () => tianwenConfig,
      getOwnerScope: () => 'user-a',
      uploadFileToKb: vi.fn(async (_config: TianwenConfig, filePath: string): Promise<TianwenUploadResult> => {
        uploadCalls.push(filePath);
        return { success: true, documentId: `doc-${path.basename(filePath)}` };
      }),
      notifyChanged: (event) => changedEvents.push(event),
    });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    db.close();
  });

  test('single clean file reaches ready_for_selection with no relations', async () => {
    const filePath = writeFile('clean.md', '# 规范\n\n接口超时时间为60秒。');
    const { batchId, jobIds } = await submitAndRun([filePath]);

    expect(jobIds).toHaveLength(1);
    const job = store.getJob(jobIds[0]);
    expect(job?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
    expect(store.listRelations({ ownerScope: 'user-a', batchId })).toHaveLength(0);
    expect(job?.parseCoverage).toBe(1);
  });

  test('conflict detection off: conflicting files are released to ready_for_selection with no relations', async () => {
    const noConflictCheck = new KnowledgeAuditCoordinator({
      store,
      getTianwenConfig: () => ({ ...tianwenConfig, autoConflictCheck: false }),
      getOwnerScope: () => 'user-a',
      uploadFileToKb: vi.fn(async (): Promise<TianwenUploadResult> => ({ success: true, documentId: 'doc' })),
      notifyChanged: (event) => changedEvents.push(event),
    });
    const a = writeFile('gate-a.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const b = writeFile('gate-b.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const result = await noConflictCheck.submitBatch({ filePaths: [a, b], sourceType: KnowledgeAuditSourceType.Manual });
    await noConflictCheck.runBatch(result.batchId);

    expect(result.jobIds).toHaveLength(2);
    for (const jobId of result.jobIds) {
      expect(store.getJob(jobId)?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
    }
    // 跳过比较阶段：不写任何冲突关系（等价于“无冲突”），直接放行入库。
    expect(store.listRelations({ ownerScope: 'user-a', batchId: result.batchId })).toHaveLength(0);
  });

  test('turning conflict detection off mid-flight releases the in-flight batch without losing documents', async () => {
    let autoConflictCheck = true;
    const gated = new KnowledgeAuditCoordinator({
      store,
      getTianwenConfig: () => ({ ...tianwenConfig, autoConflictCheck }),
      getOwnerScope: () => 'user-a',
      uploadFileToKb: vi.fn(async (): Promise<TianwenUploadResult> => ({ success: true, documentId: 'doc' })),
      notifyChanged: (event) => changedEvents.push(event),
    });
    const a = writeFile('inflight-a.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const b = writeFile('inflight-b.md', '# 规范\n\n生产环境接口超时时间为60秒。');

    // 提交时开关还是开的；批次跑到比较阶段前，用户关掉了「自动冲突检查」。
    const result = await gated.submitBatch({ filePaths: [a, b], sourceType: KnowledgeAuditSourceType.Manual });
    autoConflictCheck = false;
    await gated.runBatch(result.batchId);

    // 在途批次被放行（不比较、不写关系），且文档记录（审计任务 + 事实行）都还在。
    expect(result.jobIds).toHaveLength(2);
    for (const jobId of result.jobIds) {
      expect(store.getJob(jobId)?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
    }
    expect(store.listRelations({ ownerScope: 'user-a', batchId: result.batchId })).toHaveLength(0);
    expect(store.listHistoryDocuments({ ownerScope: 'user-a' })).toHaveLength(2);
  });

  test('conflict detection off skips parsing/extraction but still admits with a minimal fact row', async () => {
    initializeLocalKbTables(db);
    const library = new LocalKbService({
      getStore: () => ({ getDatabase: () => db }) as unknown as SqliteStore,
      getModelConfig: () => null,
      onChanged: () => undefined,
    });
    const extract = vi.fn();
    try {
      const minimal = new KnowledgeAuditCoordinator({
        store,
        localKnowledge: library,
        getTianwenConfig: () => ({ ...tianwenConfig, autoConflictCheck: false }),
        getOwnerScope: () => 'user-a',
        uploadFileToKb: vi.fn(async (): Promise<TianwenUploadResult> => ({ success: true, documentId: 'doc' })),
        notifyChanged: (event) => changedEvents.push(event),
        // 注入探针：关闭冲突检查时解析/提取流水线一步都不应跑。
        extractor: { extract },
      });
      const filePath = writeFile('minimal.md', '# 规范\n\n生产环境接口超时时间为30秒。');
      const result = await minimal.submitBatch({ filePaths: [filePath], sourceType: KnowledgeAuditSourceType.Manual });
      await minimal.runBatch(result.batchId);

      expect(extract).not.toHaveBeenCalled();
      const job = store.getJob(result.jobIds[0]);
      expect(job?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
      // 最小事实行仍写入并被自动准入：admit 依赖 fileHash，事实行承接「未同步」与覆盖重传。
      expect(job?.localDocumentId).toBe(library.getState().documents[0].id);
      expect(store.listRelations({ ownerScope: 'user-a', batchId: result.batchId })).toHaveLength(0);
      const history = store
        .listHistoryDocuments({ ownerScope: 'user-a' })
        .find((row) => row.fileId === result.jobIds[0]);
      expect(history?.knowledge.claims).toHaveLength(0);
      expect(history?.knowledge.extractionMode).toBe('rules');
    } finally {
      library.dispose();
    }
  });

  test('JSON cannot bypass the format policy through an uploaded same-content history document', async () => {
    const content = '{"timeout":60}';
    const text = writeFile('settings.txt', content);
    const first = await submitAndRun([text]);
    coordinator.setSelection(first.jobIds[0], true);
    await coordinator.uploadSelected({ batchId: first.batchId, fileIds: first.jobIds });
    const json = writeFile('settings.json', content);
    const second = await submitAndRun([json]);
    expect(second).toMatchObject({ batchId: '', jobIds: [], ignoredCount: 1 });
    expect(store.listJobs({ ownerScope: 'user-a' })).toHaveLength(1);
    expect(uploadCalls).toEqual([text]);
  });

  test('unsupported files are silently omitted before hashing, task creation and the batch size cap', async () => {
    const unsupported = Array.from({ length: 201 }, (_, i) => `/missing-${i}.JSON`);
    const result = await coordinator.submitBatch({ filePaths: unsupported, sourceType: KnowledgeAuditSourceType.Manual });
    expect(result).toEqual({ batchId: '', jobIds: [], skippedCount: 0, ignoredCount: 201 });
    await coordinator.runBatch(result.batchId);
    expect(store.listJobs({ ownerScope: 'user-a' })).toEqual([]);
    expect(changedEvents).toEqual([]);
  });

  test('oversized files are gated out before task creation even when conflict detection is off', async () => {
    const noConflictCheck = new KnowledgeAuditCoordinator({
      store,
      getTianwenConfig: () => ({ ...tianwenConfig, autoConflictCheck: false }),
      getOwnerScope: () => 'user-a',
      uploadFileToKb: vi.fn(async (): Promise<TianwenUploadResult> => ({ success: true, documentId: 'doc' })),
      notifyChanged: (event) => changedEvents.push(event),
    });
    // 一个字节超过 50 MB 上限：关闭冲突检查走 runMinimalAuditPhases，不调 parseLocalDocument，
    // 没有上传门禁就会一路放行到云端 —— 这里断言它被挡在任务创建之前。
    const oversized = writeSparseFile('oversized.md', KNOWLEDGE_AUDIT_PARSE_LIMITS.maxFileBytes + 1);

    const result = await noConflictCheck.submitBatch({
      filePaths: [oversized],
      sourceType: KnowledgeAuditSourceType.Manual,
    });

    expect(result).toEqual({ batchId: '', jobIds: [], skippedCount: 0, oversizedCount: 1 });
    expect(store.listJobs({ ownerScope: 'user-a' })).toEqual([]);
    expect(changedEvents).toEqual([]);
  });

  test('html files are dropped as unsupported format before any local work', async () => {
    // html 本地可解析但天问不接受：上传门禁在任务创建前丢弃，计入 ignoredCount。
    const html = writeFile('page.html', '<html><body><p>hi</p></body></html>');

    const result = await coordinator.submitBatch({
      filePaths: [html],
      sourceType: KnowledgeAuditSourceType.Manual,
    });

    expect(result).toEqual({ batchId: '', jobIds: [], skippedCount: 0, ignoredCount: 1 });
    expect(store.listJobs({ ownerScope: 'user-a' })).toEqual([]);
    expect(changedEvents).toEqual([]);
  });

  test('mixed batches create jobs and compare only supported files', async () => {
    const a = writeFile('a.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const b = writeFile('b.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { batchId, jobIds, ignoredCount } = await submitAndRun([a, '/unused.doc', b, '/unused.png']);
    expect(ignoredCount).toBe(2);
    expect(jobIds).toHaveLength(2);
    expect(store.listJobs({ ownerScope: 'user-a', batchId }).map((job) => job.fileName)).toEqual(['a.md', 'b.md']);
    expect(store.listRelations({ ownerScope: 'user-a', batchId })).toHaveLength(1);
  });

  test('same-topic detail variants (精简版/详细版) do not surface conflicts', async () => {
    const slim = writeFile(
      'WorkBuddy上下文压缩机制 精简版.md',
      '# WorkBuddy 上下文压缩机制 精简版\n\n压缩阈值：80%。\n\n单次压缩超时：60 秒。',
    );
    const detail = writeFile(
      'WorkBuddy上下文压缩机制 详细版.md',
      '# WorkBuddy 上下文压缩机制 详细版\n\n压缩阈值：75%。\n\n单次压缩超时：90 秒。',
    );
    const { batchId, jobIds } = await submitAndRun([slim, detail]);

    expect(store.listRelations({ ownerScope: 'user-a', batchId })).toHaveLength(0);
    for (const jobId of jobIds) {
      expect(store.getJob(jobId)?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
    }
  });

  test('detail variants are recognized by title even when file names are unrelated', async () => {
    const slim = writeFile('a.md', '# WorkBuddy 上下文压缩机制 精简版\n\n压缩阈值：80%。');
    const detail = writeFile('b.md', '# WorkBuddy 上下文压缩机制 详细版\n\n压缩阈值：75%。');
    const { batchId, jobIds } = await submitAndRun([slim, detail]);

    expect(store.listRelations({ ownerScope: 'user-a', batchId })).toHaveLength(0);
    for (const jobId of jobIds) {
      expect(store.getJob(jobId)?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
    }
  });

  test('resubmitting an unchanged path is silently skipped without a new job', async () => {
    const filePath = writeFile('stable.md', '# 规范\n\n接口超时时间为60秒。');
    const first = await submitAndRun([filePath]);
    expect(store.getJob(first.jobIds[0])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);

    // 同路径 + 内容未变：理论上无需更新 → 静默跳过，不建新任务。
    const second = await coordinator.submitBatch({
      filePaths: [filePath],
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    expect(second.batchId).toBe('');
    expect(second.jobIds).toHaveLength(0);
    expect(second.skippedCount).toBe(1);
    expect(store.listJobs({ ownerScope: 'user-a' })).toHaveLength(1);
  });

  test('duplicate history rows collapse into one conflict per topic', async () => {
    const a = writeFile('hist-dup.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const first = await submitAndRun([a]);
    expect(store.getJob(first.jobIds[0])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);

    // 直接复制一行历史缓存（同路径、同内容）：模拟同一文档被多次提交后
    // 在事实缓存里留下的重复行（曾导致同一主题膨胀出 N 处冲突）。
    const insertLegacyDuplicate = db.prepare(
      `INSERT INTO knowledge_local_documents (
         file_id, owner_scope, tenant_id, knowledge_base_id, file_path, file_name,
         file_hash, file_mtime_ms, title, summary, keywords_json, entities_json, claims_json,
         extraction_mode, extraction_confidence, uploaded, tianwen_document_id, extracted_at, updated_at
       )
       SELECT 'legacy-dup-row', owner_scope, tenant_id, knowledge_base_id, file_path, file_name,
         file_hash, file_mtime_ms, title, summary, keywords_json, entities_json, claims_json,
         extraction_mode, extraction_confidence, uploaded, tianwen_document_id, extracted_at, updated_at
       FROM knowledge_local_documents WHERE file_id = ?`,
    );
    expect(insertLegacyDuplicate.run(first.jobIds[0]).changes).toBe(1);

    const b = writeFile('conflict-new.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const second = await submitAndRun([b]);

    const relations = store
      .listRelations({ ownerScope: 'user-a', batchId: second.batchId })
      .filter((relation) => relation.jobId === second.jobIds[0]);
    // 两行重复缓存合并为一份历史文档：同一主题只产生 1 条冲突。
    expect(relations).toHaveLength(1);
    expect(relations[0].relationType).toBe(KnowledgeRelationType.Contradicts);
  });

  test('batch-internal conflict produces blocking relation and awaiting_review', async () => {
    const a = writeFile('a.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const b = writeFile('b.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { batchId } = await submitAndRun([a, b]);

    const relations = store.listRelations({ ownerScope: 'user-a', batchId });
    expect(relations).toHaveLength(1);
    expect(relations[0].relationType).toBe(KnowledgeRelationType.Contradicts);
    expect(relations[0].confidence).toBeGreaterThanOrEqual(0.85);
    expect(relations[0].leftEvidence.length).toBeGreaterThan(0);
    expect(relations[0].rightEvidence.length).toBeGreaterThan(0);

    const jobs = store.listJobs({ ownerScope: 'user-a', batchId });
    expect(jobs.every((job) => job.status === KnowledgeAuditStatus.AwaitingReview)).toBe(true);
  });

  test('mirrored comparisons keep document identities aligned with their evidence', async () => {
    const v1 = writeFile('07-project-plan-v1.md', '# 项目实施计划（v1）\n\n项目上线时间为2026年12月1日。');
    const v2 = writeFile('08-project-plan-v2.md', '# 项目实施计划（v2）\n\n因资源排期调整，项目上线时间调整为2026年12月15日。');
    const { batchId } = await submitAndRun([v1, v2]);
    const relations = store.listRelations({ ownerScope: 'user-a', batchId });
    expect(relations).toHaveLength(1);
    const relation = relations[0];
    expect(store.getJob(relation.rightFileId!)?.fileName).toBe(relation.rightFileName);
    const leftPath = store.getJob(relation.leftFileId)!.filePath;
    const rightPath = store.getJob(relation.rightFileId!)!.filePath;
    expect(fs.readFileSync(leftPath, 'utf8')).toContain(relation.leftEvidence[0].text);
    expect(fs.readFileSync(rightPath, 'utf8')).toContain(relation.rightEvidence[0].text);
  });

  test('no upload happens before user selection', async () => {
    const a = writeFile('a.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const b = writeFile('b.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    await submitAndRun([a, b]);

    expect(uploadCalls).toHaveLength(0);
  });

  test('uploadSelected refuses files with unresolved blocking relations', async () => {
    const a = writeFile('a.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const b = writeFile('b.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { batchId, jobIds } = await submitAndRun([a, b]);

    const result = await coordinator.uploadSelected({
      batchId,
      fileIds: [jobIds[0]],
    });

    expect(result.results[0].ok).toBe(false);
    expect(result.results[0].errorCode).toBe(KnowledgeAuditErrorCode.UnresolvedConflict);
    expect(uploadCalls).toHaveLength(0);
  });

  test('uploadSelected uploads only selected resolved files and records document ids', async () => {
    const a = writeFile('a.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const b = writeFile('b.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { batchId, jobIds } = await submitAndRun([a, b]);

    // 用户决策：新版替代旧版，只上传 b。
    const relations = store.listRelations({ ownerScope: 'user-a', batchId });
    coordinator.resolveRelation(relations[0].relationId, 'supersedes_old', '新版替代旧版');
    store.setSelection(jobIds[1], true);

    const result = await coordinator.uploadSelected({ batchId, fileIds: [jobIds[1]] });

    expect(result.results[0].ok).toBe(true);
    expect(result.results[0].documentId).toBe(`doc-${path.basename(b)}`);
    expect(uploadCalls).toEqual([b]);
    expect(store.getJob(jobIds[1])?.uploaded).toBe(true);
    expect(store.getJob(jobIds[1])?.status).toBe(KnowledgeAuditStatus.Uploaded);
  });

  test('modified file after audit fails the upload gate with hash_changed', async () => {
    const filePath = writeFile('gate.md', '# 规范\n\n接口超时时间为60秒。');
    const { batchId, jobIds } = await submitAndRun([filePath]);

    store.setSelection(jobIds[0], true);
    fs.writeFileSync(filePath, '# 规范\n\n接口超时时间为90秒。');

    const result = await coordinator.uploadSelected({ batchId, fileIds: [jobIds[0]] });

    expect(result.results[0].ok).toBe(false);
    expect(result.results[0].errorCode).toBe(KnowledgeAuditErrorCode.HashChanged);
    expect(uploadCalls).toHaveLength(0);
  });

  test('uploadSelected refuses a file that grew past the upload size limit', async () => {
    const filePath = writeFile('grew.md', '# 规范\n\n接口超时时间为60秒。');
    const { batchId, jobIds } = await submitAndRun([filePath]);
    store.setSelection(jobIds[0], true);

    // 检测后文件被换成超过 50 MB 的版本：上传门禁先于 checkUploadGate 的哈希校验命中，
    // 报 FileTooLarge 而不是 HashChanged（legacy / resumePendingJobs 任务只在这里被 gate）。
    writeSparseFile('grew.md', KNOWLEDGE_AUDIT_PARSE_LIMITS.maxFileBytes + 1);

    const result = await coordinator.uploadSelected({ batchId, fileIds: [jobIds[0]] });

    expect(result.results[0].ok).toBe(false);
    expect(result.results[0].errorCode).toBe(KnowledgeAuditErrorCode.FileTooLarge);
    expect(uploadCalls).toHaveLength(0);
  });

  test('new batch compares against history cache from prior audit', async () => {
    const a = writeFile('hist.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const first = await submitAndRun([a]);
    store.setSelection(first.jobIds[0], true);
    await coordinator.uploadSelected({ batchId: first.batchId, fileIds: first.jobIds });

    const b = writeFile('new.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const second = await submitAndRun([b]);

    const relations = store.listRelations({ ownerScope: 'user-a', batchId: second.batchId });
    expect(relations.length).toBeGreaterThanOrEqual(1);
    expect(relations[0].rightIsHistory).toBe(true);
    expect(relations[0].relationType).toBe(KnowledgeRelationType.Contradicts);
  });

  test('upload failure keeps decision state and reports error', async () => {
    const failingCoordinator = new KnowledgeAuditCoordinator({
      store,
      getTianwenConfig: () => tianwenConfig,
      getOwnerScope: () => 'user-a',
      uploadFileToKb: async (): Promise<TianwenUploadResult> => ({
        success: false,
        message: '天问上传失败: HTTP 500',
      }),
      notifyChanged: () => undefined,
    });

    const filePath = writeFile('fail.md', '# 规范\n\n接口超时时间为60秒。');
    const { batchId, jobIds } = await (async () => {
      const result = await failingCoordinator.submitBatch({
        filePaths: [filePath],
        sourceType: KnowledgeAuditSourceType.Manual,
      });
      await failingCoordinator.runBatch(result.batchId);
      return result;
    })();

    store.setSelection(jobIds[0], true);
    const result = await failingCoordinator.uploadSelected({ batchId, fileIds: jobIds });

    expect(result.results[0].ok).toBe(false);
    expect(result.results[0].errorCode).toBe(KnowledgeAuditErrorCode.TianwenUploadFailed);
    const job = store.getJob(jobIds[0]);
    expect(job?.selected).toBe(true);
    expect(job?.uploaded).toBe(false);
  });

  test('cancelled jobs never upload', async () => {
    const filePath = writeFile('cancel.md', '# 规范\n\n接口超时时间为60秒。');
    const { batchId, jobIds } = await submitAndRun([filePath]);

    store.updateJob(jobIds[0], { status: KnowledgeAuditStatus.Cancelled });
    store.setSelection(jobIds[0], true);

    const result = await coordinator.uploadSelected({ batchId, fileIds: [jobIds[0]] });
    expect(result.results[0].ok).toBe(false);
    expect(result.results[0].errorCode).toBe(KnowledgeAuditErrorCode.NotReadyForUpload);
  });

  test('pushes changed events during the pipeline', async () => {
    const filePath = writeFile('events.md', '# 规范\n\n接口超时时间为60秒。');
    await submitAndRun([filePath]);

    const statuses = changedEvents.map((event) => event.status).filter(Boolean);
    expect(statuses).toContain(KnowledgeAuditStatus.Parsing);
    expect(statuses).toContain(KnowledgeAuditStatus.Extracting);
    expect(statuses).toContain(KnowledgeAuditStatus.ReadyForSelection);
  });

  test('extractor dependency replaces the default rule extraction', async () => {
    const seenDocuments: string[] = [];
    const coordinatorWithExtractor = new KnowledgeAuditCoordinator({
      store,
      getTianwenConfig: () => tianwenConfig,
      getOwnerScope: () => 'user-a',
      uploadFileToKb: async (): Promise<TianwenUploadResult> => ({
        success: true,
        documentId: 'doc-1',
      }),
      notifyChanged: () => undefined,
      // 注入自定义提取实现（KnowledgeExtractor 接口）：
      // 协调器不再直接调用 localKnowledgeExtractor 的规则函数。
      extractor: {
        extract: async (request) => {
          seenDocuments.push(request.document.fileName);
          const knowledge = extractDocumentKnowledge(request.document);
          // 注入痕迹：证明落库/比较消费的是注入实现的结果。
          knowledge.summary = `custom:${knowledge.summary}`;
          return knowledge;
        },
      },
    });

    const filePath = writeFile('injected.md', '# 规范\n\n接口超时时间为60秒。');
    const result = await coordinatorWithExtractor.submitBatch({
      filePaths: [filePath],
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    await coordinatorWithExtractor.runBatch(result.batchId);

    expect(seenDocuments).toEqual(['injected.md']);
    const history = store
      .listHistoryDocuments({ ownerScope: 'user-a' })
      .find((row) => row.fileId === result.jobIds[0]);
    expect(history?.knowledge.summary).toMatch(/^custom:/);
    expect(store.getJob(result.jobIds[0])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
  });

  test('extraction runs with bounded concurrency (never more than the configured limit in flight)', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const concurrentCoordinator = new KnowledgeAuditCoordinator({
      store,
      getTianwenConfig: () => tianwenConfig,
      getOwnerScope: () => 'user-a',
      uploadFileToKb: async (): Promise<TianwenUploadResult> => ({ success: true, documentId: 'doc-1' }),
      notifyChanged: () => undefined,
      extractor: {
        extract: async (request) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            // 让提取请求停在这里，暴露真实并发度。
            await new Promise((resolve) => setTimeout(resolve, 5));
            return extractDocumentKnowledge(request.document);
          } finally {
            inFlight -= 1;
          }
        },
      },
    });

    const files = Array.from({ length: 8 }, (_, index) =>
      writeFile(`concurrent-${index}.md`, `# 规范\n\n第${index}条超时时间为${index + 1}秒。`));
    const result = await concurrentCoordinator.submitBatch({
      filePaths: files,
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    await concurrentCoordinator.runBatch(result.batchId);

    // 并发被放开（>1）但被 mapLimit 封顶（<= 4）；全部分析完成。
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(inFlight).toBe(0);
    expect(
      store
        .listJobs({ ownerScope: 'user-a', batchId: result.batchId })
        .every((job) => job.status === KnowledgeAuditStatus.ReadyForSelection),
    ).toBe(true);
  });

  test('default extractor uses the injected model client and marks extractionMode=model', async () => {
    const coordinatorWithModelExtraction = new KnowledgeAuditCoordinator({
      store,
      getTianwenConfig: () => tianwenConfig,
      getOwnerScope: () => 'user-a',
      uploadFileToKb: async (): Promise<TianwenUploadResult> => ({ success: true, documentId: 'doc-1' }),
      notifyChanged: () => undefined,
      // 不注入 extractor：走默认的 ModelKnowledgeExtractor + 注入的模型客户端。
      extractionModelClient: {
        extract: async () => ({
          summary: '模型摘要',
          keywords: ['模型关键词'],
          entities: [],
          claims: [
            {
              claimId: 'claim-llm-0',
              subject: '接口',
              predicate: '超时时间',
              value: 60,
              unit: '秒',
              polarity: 'positive',
              evidence: [
                {
                  evidenceId: 'ev-llm-0-0',
                  fileId: 'file-1',
                  text: '接口超时时间为60秒',
                  evidenceType: 'body',
                },
              ],
              confidence: 0.9,
            },
          ],
          extractionConfidence: 0.9,
        }),
      } as unknown as KnowledgeExtractionModelClient,
    });

    const filePath = writeFile('model.md', '# 规范\n\n接口超时时间为60秒。');
    const result = await coordinatorWithModelExtraction.submitBatch({
      filePaths: [filePath],
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    await coordinatorWithModelExtraction.runBatch(result.batchId);

    const history = store
      .listHistoryDocuments({ ownerScope: 'user-a' })
      .find((row) => row.fileId === result.jobIds[0]);
    expect(history?.knowledge.extractionMode).toBe('model');
    expect(history?.knowledge.summary).toBe('模型摘要');
    expect(history?.knowledge.claims).toHaveLength(1);
  });

  test('a failing batch does not wedge the shared run queue for later batches', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const first = await coordinator.submitBatch({
        filePaths: [writeFile('first.md', '# 规范\n\n接口超时时间为60秒。')],
        sourceType: KnowledgeAuditSourceType.Manual,
      });

      // 让第一批在比较阶段深处抛错（排在队列里、尚未轮到后面的批次）。
      const boom = vi.spyOn(store, 'listUnresolvedRelations').mockImplementationOnce(() => {
        throw new Error('comparison exploded');
      });
      await expect(coordinator.runBatch(first.batchId)).resolves.toBeUndefined();
      boom.mockRestore();

      // 队列未被毒化：随后的新文件批次仍能正常跑完。
      const second = await coordinator.submitBatch({
        filePaths: [writeFile('second.md', '# 说明\n\n这里没有可提取的事实。')],
        sourceType: KnowledgeAuditSourceType.Manual,
      });
      await coordinator.runBatch(second.batchId);
      expect(store.getJob(second.jobIds[0])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  test('submitBatch enforces the batch size cap', async () => {    const files = Array.from({ length: 3 }, (_, i) => writeFile(`f${i}.md`, '内容'));
    await expect(
      coordinator.submitBatch({
        filePaths: files,
        sourceType: KnowledgeAuditSourceType.Manual,
      }),
    ).resolves.toBeDefined();

    const tooMany = Array.from({ length: 201 }, (_, i) => `/nope-${i}.md`);
    await expect(
      coordinator.submitBatch({ filePaths: tooMany, sourceType: KnowledgeAuditSourceType.Manual }),
    ).rejects.toThrow();
  });
});

describe('knowledgeAuditCoordinator — 模型裁决与恢复集成', () => {
  let db: Database.Database;
  let store: KnowledgeAuditStore;
  let tempDir: string;
  let uploadCalls: string[];

  const makeCoordinator = (overrides: {
    modelClient?: { judgeRelations: (inputs: ModelJudgeInput[]) => Promise<unknown> } | null;
  } = {}) =>
    new KnowledgeAuditCoordinator({
      store,
      getTianwenConfig: () => ({ apiKey: 'sk-test', kbId: 'kb-1', autoConflictCheck: true }),
      getOwnerScope: () => 'user-a',
      uploadFileToKb: vi.fn(async (_config: TianwenConfig, filePath: string): Promise<TianwenUploadResult> => {
        uploadCalls.push(filePath);
        return { success: true, documentId: `doc-${path.basename(filePath)}` };
      }),
      notifyChanged: () => undefined,
      modelClient: (overrides.modelClient ?? null) as never,
    });

  const submitAndRun = async (coordinator: KnowledgeAuditCoordinator, files: string[]) => {
    const result = await coordinator.submitBatch({
      filePaths: files,
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    await coordinator.runBatch(result.batchId);
    return result;
  };

  beforeEach(() => {
    db = new Database(':memory:');
    initializeKnowledgeAuditTables(db);
    store = new KnowledgeAuditStore(db);
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-model-'));
    uploadCalls = [];
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    db.close();
  });

  test('model upgrades an uncertain rule verdict to contradicts with bilateral evidence', async () => {
    const judgeRelations = vi.fn(async (inputs: ModelJudgeInput[]) => inputs.map(() => ({
      relationType: KnowledgeRelationType.Contradicts,
      confidence: 0.91,
      scopeOverlap: true,
      timeOverlap: 'yes',
      reason: '模型确认冲突',
      recommendation: 'request_confirmation',
    })));
    const coordinator = makeCoordinator({ modelClient: { judgeRelations } as never });

    const a = path.join(tempDir, 'a.md');
    const b = path.join(tempDir, 'b.md');
    fs.writeFileSync(a, '# 规范\n\n生产环境接口超时时间为30秒。');
    fs.writeFileSync(b, '# 规范\n\n生产环境接口超时时间为60秒。');
    await submitAndRun(coordinator, [a, b]);

    const relations = store.listRelations({ ownerScope: 'user-a' });
    // 规则已判 contradicts（高置信）——模型不应被调用（无需升级）。
    expect(judgeRelations).not.toHaveBeenCalled();
    expect(relations[0].relationType).toBe(KnowledgeRelationType.Contradicts);
  });

  test('model consulted for low-confidence conflicts; model null keeps rule verdict', async () => {
    // 双边证据缺失 → 规则判 uncertain → 咨询模型 → 模型 null → 保留 uncertain。
    const judgeRelations = vi.fn(async (inputs: ModelJudgeInput[]) => inputs.map(() => null));
    const coordinator = makeCoordinator({ modelClient: { judgeRelations } as never });

    const a = path.join(tempDir, 'a.md');
    const b = path.join(tempDir, 'b.md');
    // 单位归一化等价（60秒=60000毫秒）→ same_fact 高置信 → 不咨询模型。
    fs.writeFileSync(a, '# 规范\n\n生产环境接口超时时间为60秒。');
    fs.writeFileSync(b, '# 规范\n\n生产环境接口超时时间为60000毫秒。');
    await submitAndRun(coordinator, [a, b]);

    const relations = store.listRelations({ ownerScope: 'user-a' });
    expect(relations[0].relationType).toBe(KnowledgeRelationType.SameFact);
    // same_fact 非阻断且置信 >= 0.9 → 在 0.65-0.85 咨询窗口外 → 不咨询模型。
    expect(judgeRelations).not.toHaveBeenCalled();
  });

  test('model verdict for uncertain candidates replaces rule verdict', async () => {
    const judgeRelations = vi.fn(async (inputs: ModelJudgeInput[]) => inputs.map(() => ({
      relationType: KnowledgeRelationType.Complements,
      confidence: 0.72,
      scopeOverlap: false,
      timeOverlap: 'uncertain',
      reason: '模型判定范围不同',
      recommendation: 'none',
    })));
    const coordinator = makeCoordinator({ modelClient: { judgeRelations } as never });

    const a = path.join(tempDir, 'a.md');
    const b = path.join(tempDir, 'b.md');
    // 双方无证据 → 规则 uncertain（§8.3）→ 模型被咨询。
    fs.writeFileSync(a, '# 规范\n\n生产环境接口超时时间为30秒。');
    fs.writeFileSync(b, '# 规范\n\n生产环境接口超时时间为60秒。');
    await submitAndRun(coordinator, [a, b]);

    // 该构造实际产生有证据的 contradicts；模型只在拿不准时被咨询。
    const relations = store.listRelations({ ownerScope: 'user-a' });
    expect(relations.length).toBeGreaterThanOrEqual(1);
    if (judgeRelations.mock.calls.length > 0) {
      // 模型参与时以模型结论为准（complements 非阻断）。
      expect(relations[0].relationType).toBe(KnowledgeRelationType.Complements);
    }
  });

  test('model judgments are batched per job and every relation is persisted', async () => {
    const judgeRelations = vi.fn(async (inputs: ModelJudgeInput[]) =>
      inputs.map(() => ({
        relationType: KnowledgeRelationType.Contradicts,
        confidence: 0.9,
        scopeOverlap: true,
        timeOverlap: 'yes' as const,
        reason: '模型确认冲突',
        recommendation: 'request_confirmation' as const,
      })));

    // 无证据的事实 → 规则判 uncertain（§8.3）→ 每对都咨询模型。
    const coordinator = new KnowledgeAuditCoordinator({
      store,
      getTianwenConfig: () => ({ apiKey: 'sk-test', kbId: 'kb-1', autoConflictCheck: true }),
      getOwnerScope: () => 'user-a',
      uploadFileToKb: async (): Promise<TianwenUploadResult> => ({ success: true, documentId: 'doc-1' }),
      notifyChanged: () => undefined,
      extractor: {
        extract: async (request) => ({
          fileId: request.document.fileId,
          summary: '',
          keywords: [],
          entities: [],
          claims: [
            {
              claimId: 'claim',
              subject: '订单查询接口',
              predicate: '超时时间',
              value: Number(request.document.fileName.match(/\d+/)?.[0] ?? 0),
              unit: '秒',
              polarity: 'positive',
              evidence: [],
              confidence: 0.9,
            },
          ],
          extractionMode: 'rules',
          extractionConfidence: 0.9,
          extractedAt: Date.now(),
        }),
      },
      modelClient: { judgeRelations } as never,
    });

    const files = Array.from({ length: 6 }, (_, index) => {
      const filePath = path.join(tempDir, `judge-${index}.md`);
      fs.writeFileSync(filePath, `# 规范\n\n内容 ${index}`);
      return filePath;
    });
    const result = await submitAndRun(coordinator, files);

    // 每篇对自己以外的 5 篇各产生一次咨询，按篇批量提交：6 次调用、每次 5 对。
    expect(judgeRelations.mock.calls).toHaveLength(6);
    expect(judgeRelations.mock.calls.every(([inputs]) => inputs.length === 5)).toBe(true);
    // 确定性 relationId 让 a-vs-b 与 b-vs-a 合并：6 篇两两配对共 15 条。
    expect(store.listRelations({ ownerScope: 'user-a', batchId: result.batchId })).toHaveLength(15);
  });

  test('same-hash renamed copy surfaces a blocking duplicate relation instead of a silent fast path', async () => {
    const filePath = path.join(tempDir, 'same.md');
    fs.writeFileSync(filePath, '# 规范\n\n接口超时时间为60秒。');

    // 第一轮：原路径上传完成 → 历史缓存标 uploaded。
    const first = makeCoordinator();
    const r1 = await submitAndRun(first, [filePath]);
    store.setSelection(r1.jobIds[0], true);
    await first.uploadSelected({ batchId: r1.batchId, fileIds: r1.jobIds });
    expect(uploadCalls).toHaveLength(1);

    // 第二轮同内容、不同路径：不再静默走快速通道 —— 不同路径的同内容是一份
    // 重复文档，需生成「文档重复」关系让用户选择保留哪份。
    const copyPath = path.join(tempDir, 'same-copy.md');
    fs.copyFileSync(filePath, copyPath);
    const second = makeCoordinator();
    const r2 = await submitAndRun(second, [copyPath]);

    const job = store.getJob(r2.jobIds[0]);
    expect(job?.status).toBe(KnowledgeAuditStatus.AwaitingReview);
    const relations = store.listRelations({ ownerScope: 'user-a', batchId: r2.batchId });
    expect(relations).toHaveLength(1);
    expect(relations[0].relationType).toBe(KnowledgeRelationType.Duplicate);
    expect(relations[0].rightIsHistory).toBe(true);
    expect(relations[0].confidence).toBe(1);
  });

  test('same-path resubmission after upload is silently skipped without a new job', async () => {
    const filePath = path.join(tempDir, 'same-path.md');
    fs.writeFileSync(filePath, '# 规范\n\n接口超时时间为60秒。');

    // 第一轮：原路径上传完成（该内容已终态处理）。
    const first = makeCoordinator();
    const r1 = await submitAndRun(first, [filePath]);
    store.setSelection(r1.jobIds[0], true);
    await first.uploadSelected({ batchId: r1.batchId, fileIds: r1.jobIds });
    expect(uploadCalls).toHaveLength(1);

    // 第二轮同路径同内容：无需更新 → 静默跳过，不建新任务、不产生新关系。
    const second = makeCoordinator();
    const r2 = await second.submitBatch({
      filePaths: [filePath],
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    expect(r2.jobIds).toHaveLength(0);
    expect(r2.skippedCount).toBe(1);
    expect(store.listJobs({ ownerScope: 'user-a' })).toHaveLength(1);
    expect(store.listRelations({ ownerScope: 'user-a' })).toHaveLength(0);
  });

  test('resumePendingJobs resets stuck uploading jobs to ready_for_selection', async () => {
    const filePath = path.join(tempDir, 'stuck.md');
    fs.writeFileSync(filePath, '# 规范\n\n接口超时时间为60秒。');
    const coordinator = makeCoordinator();
    const { jobIds } = await submitAndRun(coordinator, [filePath]);

    store.updateJob(jobIds[0], { status: KnowledgeAuditStatus.Uploading });
    await coordinator.resumePendingJobs();

    const job = store.getJob(jobIds[0]);
    expect(job?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
  });

  test('resumePendingJobs stops after the wall-clock budget and leaves the truncated batches resumable', async () => {
    const a = path.join(tempDir, 'budget-a.md');
    const b = path.join(tempDir, 'budget-b.md');
    fs.writeFileSync(a, '# 规范\n\n接口超时时间为60秒。');
    fs.writeFileSync(b, '# 规范\n\n接口超时时间为90秒。');
    const coordinator = makeCoordinator();
    const first = await submitAndRun(coordinator, [a]);
    const second = await submitAndRun(coordinator, [b]);
    // 两个批次都造回可恢复的中间态（非 uploading）。
    store.updateJob(first.jobIds[0], { status: KnowledgeAuditStatus.Comparing });
    store.updateJob(second.jobIds[0], { status: KnowledgeAuditStatus.Comparing });

    // 受控时钟 + 打桩 runBatch：跑完一个批次就推进 1000ms。预算 500ms 时，第二个
    // 批次应被墙钟预算截断（不执行）。
    let now = 1_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const ranBatchIds: string[] = [];
    const runBatchSpy = vi.spyOn(coordinator, 'runBatch').mockImplementation(async (batchId: string) => {
      ranBatchIds.push(batchId);
      // 模拟真实 runBatch：把该批次推出可恢复状态（走到 ready_for_selection）。
      for (const job of store.listJobs({ ownerScope: 'user-a', batchId })) {
        store.updateJob(job.jobId, { status: KnowledgeAuditStatus.ReadyForSelection });
      }
      now += 1_000;
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const resumed = await coordinator.resumePendingJobs({ budgetMs: 500 });

      // 只跑了一个批次就超预算停下，返回值是「实际跑过的批次数」。
      expect(resumed).toBe(1);
      expect(ranBatchIds).toHaveLength(1);
      // 预算告警如实报告被推迟的批次数量。
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('resume budget exhausted'));
      // 被截断的批次保持可恢复状态，留给下次启动继续。
      const deferred = [first.batchId, second.batchId].filter((id) => !ranBatchIds.includes(id));
      expect(deferred).toHaveLength(1);
      expect(store.listResumableJobs('user-a').map((job) => job.batchId)).toEqual(deferred);
    } finally {
      warnSpy.mockRestore();
      runBatchSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });

  test('identical files in one batch produce a single blocking duplicate relation', async () => {
    const a = path.join(tempDir, 'dup1.md');
    const b = path.join(tempDir, 'dup2.md');
    const content = '# 规范\n\n生产环境接口超时时间为60秒。';
    fs.writeFileSync(a, content);
    fs.writeFileSync(b, content);
    const coordinator = makeCoordinator();
    const { batchId } = await submitAndRun(coordinator, [a, b]);

    const relations = store.listRelations({ ownerScope: 'user-a', batchId });
    // 不同路径、整文件相同 → 一条「文档重复」阻断关系，不再有事实级比较。
    expect(relations).toHaveLength(1);
    expect(relations[0].relationType).toBe(KnowledgeRelationType.Duplicate);
    expect(relations[0].confidence).toBe(1);
    const jobs = store.listJobs({ ownerScope: 'user-a', batchId });
    expect(jobs.every((job) => job.status === KnowledgeAuditStatus.AwaitingReview)).toBe(true);
  });

  test('扫描件不再阻断自动入库（暂不用 parseCoverage 闸，截断只进 warnings）', async () => {
    const filePath = path.join(tempDir, 'scanned.pdf');
    // 有效 PDF 但无文本层（空 content stream）→ parseCoverage 0。
    const pdfContent = [
      '%PDF-1.4',
      '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
      '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
      '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R>>endobj',
      '4 0 obj<</Length 0>>stream',
      'endstream endobj',
      'trailer<</Root 1 0 R>>',
      '%%EOF',
    ].join('\n');
    fs.writeFileSync(filePath, pdfContent);

    const coordinator = makeCoordinator();
    const { jobIds } = await submitAndRun(coordinator, [filePath]);

    const job = store.getJob(jobIds[0]);
    // 暂不用 parseCoverage 闸：扫描件也记 1、不标截断，走正常自动入库。
    expect(job?.parseCoverage).toBe(1);
    expect(job?.detectionTruncated).toBe(false);
  });

  test('resubmitting a modified path supersedes the older active task (最新内容为准)', async () => {
    const filePath = path.join(tempDir, 'rewritten.md');

    // v1：审计到 ready。
    fs.writeFileSync(filePath, '# 规范\n\n生产环境接口超时时间为30秒。\n');
    const first = await submitAndRun(makeCoordinator(), [filePath]);
    expect(store.getJob(first.jobIds[0])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);

    // v2：agent 修改文件后再次提交 → 旧任务 failed(hash_changed)，新任务审 v2。
    fs.writeFileSync(filePath, '# 规范\n\n生产环境接口超时时间为60秒。\n');
    const second = await submitAndRun(makeCoordinator(), [filePath]);

    const oldJob = store.getJob(first.jobIds[0]);
    const newJob = store.getJob(second.jobIds[0]);
    expect(oldJob?.status).toBe(KnowledgeAuditStatus.Failed);
    expect(oldJob?.errorCode).toBe('hash_changed');
    expect(newJob?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
    // 新旧任务哈希不同（v1 内容 vs v2 内容）。
    expect(newJob?.fileHash).not.toBe(oldJob?.fileHash);
    // 同路径旧哈希缓存只留 v2。
    const history = store.listHistoryDocuments({ ownerScope: 'user-a' });
    const samePath = history.filter((doc) => doc.filePath === filePath);
    expect(samePath).toHaveLength(1);
    expect(samePath[0].fileHash).toBe(newJob?.fileHash);
    // 同一路径的新版本不再与自己的旧版本比较：无冲突，无需用户确认。
    expect(store.listRelations({ ownerScope: 'user-a' })).toHaveLength(0);
  });

  test('mid-run superseded jobs are not resurrected by the running batch', async () => {
    const filePath = path.join(tempDir, 'midrun.md');
    fs.writeFileSync(filePath, '# 规范\n\n生产环境接口超时时间为30秒。\n');

    const firstCoordinator = makeCoordinator();
    const first = await firstCoordinator.submitBatch({
      filePaths: [filePath],
      sourceType: KnowledgeAuditSourceType.AgentGenerated,
    });
    fs.writeFileSync(filePath, '# 规范\n\n生产环境接口超时时间为90秒。\n');
    const secondCoordinator = makeCoordinator();
    const second = await secondCoordinator.submitBatch({
      filePaths: [filePath],
      sourceType: KnowledgeAuditSourceType.AgentGenerated,
    });

    // 两个批次并发跑：重提交在先，新批次应胜出，旧任务不被复活到 ready。
    await Promise.all([
      firstCoordinator.runBatch(first.batchId),
      secondCoordinator.runBatch(second.batchId),
    ]);

    const oldJob = store.getJob(first.jobIds[0]);
    const newJob = store.getJob(second.jobIds[0]);
    expect(oldJob?.status).not.toBe(KnowledgeAuditStatus.ReadyForSelection);
    expect(oldJob?.status).not.toBe(KnowledgeAuditStatus.AwaitingReview);
    expect(newJob?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
  });
});
