import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { KnowledgeAuditSourceType, KnowledgeConflictKeepChoice, KnowledgeRelationType, type LocalDocumentKnowledge } from '../../../shared/knowledgeAudit/constants';
import type { SqliteStore } from '../../sqliteStore';
import { LocalKbService } from '../docClassify/localKbService';
import { initializeLocalKbTables } from '../docClassify/localKbStore';
import { KnowledgeAuditCoordinator } from './knowledgeAuditCoordinator';
import type { KnowledgeAuditModelClient } from './knowledgeAuditModelClient';
import type { KnowledgeExtractor } from './knowledgeExtractor';
import { initializeKnowledgeAuditTables, KnowledgeAuditStore, type RelationRow } from './localKnowledgeStore';

describe('automatic admission after conflict choices', () => {
  let root: string;
  let db: Database.Database;
  let store: KnowledgeAuditStore;
  let library: LocalKbService;
  let coordinator: KnowledgeAuditCoordinator;
  const upload = vi.fn(async () => ({ success: true }));
  const changed = vi.fn();
  const write = (name: string, timeout: number) => {
    const filePath = path.join(root, name);
    fs.writeFileSync(filePath, `# 规范\n\n生产环境接口超时时间为${timeout}秒。`);
    return filePath;
  };
  const run = async (files: string[]) => {
    const batch = await coordinator.submitBatch({ filePaths: files, sourceType: KnowledgeAuditSourceType.Manual });
    await coordinator.runBatch(batch.batchId);
    return batch;
  };
  const relations = (batchId: string) => store.listRelations({ ownerScope: 'owner', batchId });
  const keep = (relation: RelationRow, jobId: string) => coordinator.resolveConflictChoice(
    relation.relationId, relation.leftFileId === jobId ? KnowledgeConflictKeepChoice.A : KnowledgeConflictKeepChoice.B,
  );
  const keepBoth = (relation: RelationRow) => coordinator.resolveConflictChoice(
    relation.relationId, KnowledgeConflictKeepChoice.Both,
  );

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'automatic-knowledge-'));
    db = new Database(':memory:');
    initializeKnowledgeAuditTables(db);
    initializeLocalKbTables(db);
    store = new KnowledgeAuditStore(db);
    library = new LocalKbService({
      getStore: () => ({ getDatabase: () => db }) as unknown as SqliteStore,
      getModelConfig: () => null,
      onChanged: changed,
    });
    coordinator = new KnowledgeAuditCoordinator({
      store, localKnowledge: library, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb', autoConflictCheck: true }),
      uploadFileToKb: upload, notifyChanged: changed,
    });
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    library.dispose();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('keep both automatically admits both without checkbox selection or cloud upload', async () => {
    const batch = await run([write('a.md', 30), write('b.md', 60)]);
    expect(library.getState().documents).toHaveLength(0);
    const relation = relations(batch.batchId)[0];
    coordinator.resolveConflictChoice(relation.relationId, KnowledgeConflictKeepChoice.Both);
    expect(library.getState().documents.map((doc) => doc.name).sort()).toEqual(['a.md', 'b.md']);
    expect(batch.jobIds.every((id) => store.getJob(id)?.localDocumentId)).toBe(true);
    expect(upload).not.toHaveBeenCalled();
  });

  test('keep one deletes only the excluded pending record, never either disk file', async () => {
    const a = write('a.md', 30);
    const b = write('b.md', 60);
    const batch = await run([a, b]);
    keep(relations(batch.batchId)[0], batch.jobIds[0]);
    expect(library.getState().documents.map((doc) => doc.name)).toEqual(['a.md']);
    expect(store.getJob(batch.jobIds[1])).toBeUndefined();
    expect(fs.existsSync(a)).toBe(true);
    expect(fs.existsSync(b)).toBe(true);
    expect(upload).not.toHaveBeenCalled();
  });

  test('a keep in one conflict cannot override exclusion in another conflict', async () => {
    const paths = [write('a.md', 30), write('b.md', 60), write('c.md', 90)];
    const batch = await run(paths);
    const [a, b, c] = batch.jobIds;
    const pair = (x: string, y: string) => relations(batch.batchId).find((rel) => (
      [rel.leftFileId, rel.rightFileId].includes(x) && [rel.leftFileId, rel.rightFileId].includes(y)
    ))!;
    const ab = pair(a, b);
    coordinator.resolveConflictChoice(ab.relationId, KnowledgeConflictKeepChoice.Both);
    expect(library.getState().documents).toHaveLength(0);
    keep(pair(a, c), c);
    expect(store.getJob(a)).toBeUndefined();
    expect(library.getState().documents).toHaveLength(0);
    coordinator.resolveConflictChoice(pair(b, c).relationId, KnowledgeConflictKeepChoice.Both);
    expect(library.getState().documents.map((doc) => doc.name).sort()).toEqual(['b.md', 'c.md']);
    expect(paths.every((filePath) => fs.existsSync(filePath))).toBe(true);
    await coordinator.resumePendingJobs();
    expect(library.getState().documents.map((doc) => doc.name).sort()).toEqual(['b.md', 'c.md']);
    expect(upload).not.toHaveBeenCalled();
  });

  test('a pending historical side cannot auto-admit while a later batch still conflicts with it', async () => {
    const batch = await run([write('a.md', 30), write('b.md', 60)]);
    const addFiles = library.addFiles.bind(library);
    const copyFailure = vi.spyOn(library, 'addFiles').mockImplementation((files, origin) => {
      if (files.some((filePath) => path.basename(filePath) === 'a.md')) throw new Error('Temporary copy failure');
      return addFiles(files, origin);
    });
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    coordinator.resolveConflictChoice(relations(batch.batchId)[0].relationId, KnowledgeConflictKeepChoice.Both);
    expect(store.getJob(batch.jobIds[0])?.localDocumentId).toBeUndefined();
    const next = await run([write('c.md', 90)]);
    copyFailure.mockRestore();
    errorLog.mockRestore();
    await coordinator.resumePendingJobs();
    expect(store.getJob(batch.jobIds[0])?.localDocumentId).toBeUndefined();
    expect(library.getState().documents.map((doc) => doc.name)).toEqual(['b.md']);
    const laterConflict = relations(next.batchId).find((rel) => rel.rightFileId === batch.jobIds[0])!;
    keep(laterConflict, next.jobIds[0]);
    expect(store.getJob(batch.jobIds[0])).toBeUndefined();
    expect(library.getState().documents.map((doc) => doc.name)).toEqual(['b.md']);
  });

  test('removing or losing a pending peer releases its survivor for automatic admission', async () => {
    const a = write('a.md', 30);
    const batch = await run([a, write('b.md', 60)]);
    fs.unlinkSync(a);
    coordinator.pruneMissingJobs();
    expect(store.getJob(batch.jobIds[0])).toBeUndefined();
    expect(library.getState().documents.map((doc) => doc.name)).toEqual(['b.md']);
    expect(store.getJob(batch.jobIds[1])?.localConfirmationRequired).toBe(false);
  });

  test('keep neither never admits the other side while excluded records are being removed', async () => {
    const files = [write('a.md', 30), write('b.md', 60)];
    const batch = await run(files);
    coordinator.resolveConflictChoice(relations(batch.batchId)[0].relationId, KnowledgeConflictKeepChoice.None);
    expect(library.getState().documents).toHaveLength(0);
    expect(store.listJobs({ ownerScope: 'owner', batchId: batch.batchId })).toEqual([]);
    expect(files.every((filePath) => fs.existsSync(filePath))).toBe(true);
    await coordinator.resumePendingJobs();
    expect(library.getState().documents).toHaveLength(0);
  });

  test('excluding an admitted historical side removes its local record but never its source file', async () => {
    const oldPath = write('old.md', 30);
    const old = await run([oldPath]);
    const fresh = await run([write('new.md', 60)]);
    const relation = relations(fresh.batchId)[0];
    expect(relation.rightIsHistory).toBe(true);
    keep(relation, fresh.jobIds[0]);

    // The excluded admitted side leaves the library; the kept new side is admitted instead.
    expect(library.getState().documents.map((doc) => doc.name)).toEqual(['new.md']);
    expect(fs.existsSync(oldPath)).toBe(true);
    expect(store.getJob(old.jobIds[0])).toBeUndefined();
    expect(store.hasHistoryDocument(old.jobIds[0], 'owner')).toBe(false);
    expect(store.getJob(fresh.jobIds[0])?.localDocumentId).toBe(library.getState().documents[0].id);
  });

  test('keeping the new side of an identical-content duplicate replaces the admitted record', async () => {
    await run([write('first.md', 30)]);
    const duplicate = await run([write('duplicate.md', 30)]);
    const relation = relations(duplicate.batchId).find((rel) => rel.relationType === KnowledgeRelationType.Duplicate);
    expect(relation).toBeDefined();

    keep(relation!, duplicate.jobIds[0]);

    // 知识库不存副本、判重按路径：保留新文档 = 旧记录离开本地库，新路径成为库里唯一那条。
    expect(library.getState().documents.map((doc) => doc.name)).toEqual(['duplicate.md']);
    const duplicateDoc = store.getJob(duplicate.jobIds[0])?.localDocumentId;
    expect(duplicateDoc).toBe(library.getState().documents[0].id);
    // 两个源文件都还在：库里删的只是记录。
    expect(fs.existsSync(path.join(root, 'first.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'duplicate.md'))).toBe(true);
  });

  test('keeping both sides of an identical-content duplicate keeps two independent records', async () => {
    const first = await run([write('first.md', 30)]);
    const duplicate = await run([write('duplicate.md', 30)]);
    const relation = relations(duplicate.batchId).find((rel) => rel.relationType === KnowledgeRelationType.Duplicate)!;

    keepBoth(relation);

    expect(library.getState().documents).toHaveLength(2);
    const firstDoc = store.getJob(first.jobIds[0])?.localDocumentId;
    const duplicateDoc = store.getJob(duplicate.jobIds[0])?.localDocumentId;
    expect(firstDoc).toBeDefined();
    expect(duplicateDoc).toBeDefined();
    expect(duplicateDoc).not.toBe(firstDoc);
  });

  test('a comparison error releases the job as no-conflict and still auto-admits it', async () => {
    // 同一 (主体,属性) 但范围不重叠 → 规则判 complements(0.8) → 会咨询模型；
    // 模型直接抛错时，比较阶段必须吞掉、把任务放开（就当没冲突），并照样自动入库。
    const scopedExtractor: KnowledgeExtractor = {
      async extract({ document }): Promise<LocalDocumentKnowledge> {
        const dev = document.fileName.startsWith('dev-');
        return {
          fileId: document.fileId,
          summary: '',
          keywords: [],
          entities: [],
          claims: [{
            claimId: 'c1',
            subject: '接口',
            predicate: '超时时间',
            value: dev ? 30 : 60,
            unit: '秒',
            scope: [dev ? '开发环境' : '生产环境'],
            polarity: 'positive',
            evidence: [{ evidenceId: 'e1', fileId: document.fileId, text: document.text, evidenceType: 'body' }],
            confidence: 0.9,
          }],
          extractionMode: 'rules',
          extractionConfidence: 0.9,
          extractedAt: Date.now(),
        };
      },
    };
    const throwingJudge = {
      judgeRelations: async () => { throw new Error('judge boom'); },
      judgeRelation: async () => { throw new Error('judge boom'); },
    } as unknown as KnowledgeAuditModelClient;
    const isolated = new KnowledgeAuditCoordinator({
      store,
      localKnowledge: library,
      getOwnerScope: () => 'owner',
      getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb', autoConflictCheck: true }),
      uploadFileToKb: upload,
      notifyChanged: changed,
      extractor: scopedExtractor,
      modelClient: throwingJudge,
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const batch = await isolated.submitBatch({
      filePaths: [write('dev-1.md', 30), write('prod-1.md', 60)],
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    await isolated.runBatch(batch.batchId);

    const jobs = batch.jobIds.map((id) => store.getJob(id));
    // 不卡在中间态、不阻断：任务放开。
    expect(jobs.every((job) => job?.status === 'ready_for_selection')).toBe(true);
    // 即便比较阶段出错，也回退到自动加入本地知识库。
    expect(jobs.every((job) => Boolean(job?.localDocumentId))).toBe(true);
    expect(library.getState().documents).toHaveLength(2);
  });
});
