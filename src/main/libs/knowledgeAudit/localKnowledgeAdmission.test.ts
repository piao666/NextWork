import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { isKnowledgeAuditInboxJob, KnowledgeAuditErrorCode, KnowledgeAuditSourceType, KnowledgeAuditStatus, KnowledgeDecisionAction } from '../../../shared/knowledgeAudit/constants';
import { LocalKbService } from '../docClassify/localKbService';
import { KnowledgeAuditCoordinator } from './knowledgeAuditCoordinator';
import { initializeKnowledgeAuditTables, KnowledgeAuditStore } from './localKnowledgeStore';

describe('audit to local knowledge admission', () => {
  let db: Database.Database;
  let store: KnowledgeAuditStore;
  let root: string;
  let localKnowledge: LocalKbService;
  let coordinator: KnowledgeAuditCoordinator;
  const upload = vi.fn(async () => ({ success: true, documentId: 'cloud-doc' }));
  const changed = vi.fn();
  const localChanged = vi.fn();
  const write = (name: string, content: string) => {
    const filePath = path.join(root, name);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
    return filePath;
  };
  const run = async (filePaths: string[]) => {
    const batch = await coordinator.submitBatch({ filePaths, sourceType: KnowledgeAuditSourceType.Manual });
    await coordinator.runBatch(batch.batchId);
    return batch;
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-admission-'));
    db = new Database(':memory:');
    initializeKnowledgeAuditTables(db);
    store = new KnowledgeAuditStore(db);
    localKnowledge = new LocalKbService({
      rootDir: path.join(root, 'kb'), getModelConfig: () => null, onChanged: localChanged,
    });
    coordinator = new KnowledgeAuditCoordinator({
      store, localKnowledge, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
      uploadFileToKb: upload, notifyChanged: changed,
    });
    vi.clearAllMocks();
  });
  afterEach(() => {
    localKnowledge.dispose();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('legacy approved JSON jobs cannot enter local knowledge or upload after the format policy changes', async () => {
    const content = '{"timeout":60}';
    const source = write('legacy.json', content);
    const job = store.createJob({
      batchId: 'legacy', ownerScope: 'owner', filePath: source, fileName: 'legacy.json',
      fileHash: createHash('sha256').update(content).digest('hex'), sourceType: KnowledgeAuditSourceType.Manual,
    });
    store.updateJob(job.jobId, { status: KnowledgeAuditStatus.ReadyForSelection });
    coordinator.setSelection(job.jobId, true);
    await coordinator.resumePendingJobs();
    const request = { batchId: job.batchId, fileIds: [job.jobId] };
    for (const result of [await coordinator.addToLocal(request), await coordinator.uploadSelected(request)]) {
      expect(result.results[0]).toMatchObject({ ok: false, errorCode: KnowledgeAuditErrorCode.UnsupportedFormat });
    }
    expect(localKnowledge.getState().documents).toHaveLength(0);
    expect(upload).not.toHaveBeenCalled();
  });

  test('a clean file enters the local tree, leaves the conflict inbox and does not upload', async () => {
    const source = write('clean.md', '# 规范\n\n接口超时时间为60秒。');
    const { jobIds } = await run([source]);
    const documents = localKnowledge.getState().documents;
    expect(documents).toHaveLength(1);
    expect(documents[0].sourcePath).toBe(source);
    expect(fs.readFileSync(documents[0].filePath, 'utf8')).toBe(fs.readFileSync(source, 'utf8'));
    const job = store.getJob(jobIds[0])!;
    expect(job.localDocumentId).toBe(documents[0].id);
    expect(isKnowledgeAuditInboxJob(job)).toBe(false);
    expect(localChanged).toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  test('conflicting files stay outside the tree until selected and admitted, without cloud upload', async () => {
    const a = write('a.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const b = write('b.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { batchId, jobIds } = await run([a, b]);
    expect(localKnowledge.getState().documents).toHaveLength(0);
    const relation = store.listRelations({ ownerScope: 'owner', batchId })[0];
    coordinator.setSelection(jobIds[0], true);
    const blocked = await coordinator.addToLocal({ batchId, fileIds: jobIds });
    expect(blocked.results.every((item) => !item.ok)).toBe(true);
    coordinator.resolveRelation(relation.relationId, KnowledgeDecisionAction.KeepBoth);
    expect(localKnowledge.getState().documents).toHaveLength(0);
    const result = await coordinator.addToLocal({ batchId, fileIds: jobIds });
    expect(result.results.map((item) => item.ok)).toEqual([true, false]);
    expect(localKnowledge.getState().documents.map((doc) => doc.name)).toEqual(['a.md']);
    expect(isKnowledgeAuditInboxJob(store.getJob(jobIds[0])!)).toBe(false);
    expect(isKnowledgeAuditInboxJob(store.getJob(jobIds[1])!)).toBe(true);
    expect(upload).not.toHaveBeenCalled();
  });

  test('deleting the other side releases the surviving document instead of stranding it in review', async () => {
    const a = write('a.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const b = write('b.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { jobIds } = await run([a, b]);
    store.deleteJob(jobIds[0], 'owner');
    coordinator.reconcileAfterDeletion();
    expect(store.getJob(jobIds[1])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
    expect(localKnowledge.getState().documents).toHaveLength(0);
    coordinator.setSelection(jobIds[1], true);
    await coordinator.addToLocal({ batchId: store.getJob(jobIds[1])!.batchId, fileIds: [jobIds[1]] });
    expect(localKnowledge.getState().documents.map((doc) => doc.name)).toEqual(['b.md']);
    expect(isKnowledgeAuditInboxJob(store.getJob(jobIds[1])!)).toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });

  test('sequential bulk deletion never admits a peer between deletes', async () => {
    const { jobIds } = await run([
      write('a.md', '# 规范\n\n生产环境接口超时时间为30秒。'),
      write('b.md', '# 规范\n\n生产环境接口超时时间为60秒。'),
    ]);
    for (const jobId of jobIds) {
      coordinator.setSelection(jobId, true);
      store.deleteJob(jobId, 'owner');
      coordinator.reconcileAfterDeletion();
      expect(localKnowledge.getState().documents).toHaveLength(0);
    }
    await coordinator.resumePendingJobs();
    expect(localKnowledge.getState().documents).toHaveLength(0);
  });

  test('keep neither remains excluded after peer deletion and application recovery', async () => {
    const { batchId, jobIds } = await run([
      write('a.md', '# 规范\n\n生产环境接口超时时间为30秒。'),
      write('b.md', '# 规范\n\n生产环境接口超时时间为60秒。'),
    ]);
    const relation = store.listRelations({ ownerScope: 'owner', batchId })[0];
    coordinator.resolveRelation(relation.relationId, KnowledgeDecisionAction.Excluded);
    store.deleteJob(jobIds[0], 'owner');
    coordinator.reconcileAfterDeletion();
    await coordinator.resumePendingJobs();
    expect(localKnowledge.getState().documents).toHaveLength(0);
    expect(isKnowledgeAuditInboxJob(store.getJob(jobIds[1])!)).toBe(true);
  });

  test('resubmitting a changed original preserves approval of its existing local copy', async () => {
    const source = write('note.md', '# 水果\n\n苹果很好吃。');
    const first = await run([source]);
    const copyPath = store.getJob(first.jobIds[0])!.localFilePath;
    fs.writeFileSync(source, '# 旅行\n\n这里记录出游的见闻。');
    await run([source]);
    expect(store.getJob(first.jobIds[0])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
    coordinator.setSelection(first.jobIds[0], true);
    const result = await coordinator.uploadSelected({ batchId: first.batchId, fileIds: first.jobIds });
    expect(result.results[0].ok).toBe(true);
    expect(upload).toHaveBeenCalledWith(expect.anything(), copyPath);
  });

  test('parse uploads the admitted copy even after the original is deleted', async () => {
    const source = write('clean.md', '# 规范\n\n接口超时时间为60秒。');
    const { batchId, jobIds } = await run([source]);
    const copy = localKnowledge.getState().documents[0];
    expect(copy).toBeDefined();
    fs.unlinkSync(source);
    coordinator.setSelection(jobIds[0], true);
    const result = await coordinator.uploadSelected({ batchId, fileIds: jobIds });
    expect(result.results[0].ok).toBe(true);
    expect(upload).toHaveBeenCalledWith(expect.anything(), copy.filePath);
  });

  test('renamed same-name files retain distinct local links and repeated content is deduplicated', async () => {
    const a = write('one/note.md', '# 水果\n\n苹果很好吃。');
    const b = write('two/note.md', '# 旅行\n\n这里记录出游的见闻。');
    const { jobIds } = await run([a, b]);
    const documents = localKnowledge.getState().documents;
    expect(documents).toHaveLength(2);
    expect(new Set(jobIds.map((id) => store.getJob(id)?.localDocumentId)).size).toBe(2);
    const again = await run([a]);
    expect(localKnowledge.getState().documents).toHaveLength(2);
    expect(store.getJob(again.jobIds[0])?.localDocumentId).toBe(store.getJob(jobIds[0])?.localDocumentId);
  });

  test('changed admitted copy is blocked from parsing by the existing hash gate', async () => {
    const { batchId, jobIds } = await run([write('clean.md', '# 规范\n\n接口超时时间为60秒。')]);
    const doc = localKnowledge.getState().documents[0];
    expect(doc).toBeDefined();
    fs.writeFileSync(doc.filePath, 'changed');
    coordinator.setSelection(jobIds[0], true);
    const result = await coordinator.uploadSelected({ batchId, fileIds: jobIds });
    expect(result.results[0].errorCode).toBe(KnowledgeAuditErrorCode.HashChanged);
    expect(upload).not.toHaveBeenCalled();
  });

  test('incomplete checks require explicit local admission and never auto-admit on recovery', async () => {
    const source = write('partial.md', '# 内容\n\n内容。');
    const legacy = new KnowledgeAuditCoordinator({
      store, getOwnerScope: () => 'owner', getTianwenConfig: () => undefined,
      uploadFileToKb: upload, notifyChanged: changed,
    });
    const { batchId, jobIds } = await legacy.submitBatch({ filePaths: [source], sourceType: KnowledgeAuditSourceType.Manual });
    await legacy.runBatch(batchId);
    store.updateJob(jobIds[0], { detectionTruncated: true });
    await coordinator.resumePendingJobs();
    expect(localKnowledge.getState().documents).toHaveLength(0);
    coordinator.setSelection(jobIds[0], true);
    expect((await coordinator.addToLocal({ batchId: 'wrong-batch', fileIds: jobIds })).results[0].ok).toBe(false);
    expect((await coordinator.addToLocal({ batchId, fileIds: jobIds })).results[0].ok).toBe(true);
    expect(localKnowledge.getState().documents).toHaveLength(1);
    expect(upload).not.toHaveBeenCalled();
  });

  test('startup admits legacy clean ready jobs and preserves their local link on repeated recovery', async () => {
    const source = write('legacy.md', '# 规范\n\n接口超时时间为60秒。');
    const legacy = new KnowledgeAuditCoordinator({
      store, getOwnerScope: () => 'owner', getTianwenConfig: () => undefined,
      uploadFileToKb: upload, notifyChanged: changed,
    });
    const { batchId, jobIds } = await legacy.submitBatch({ filePaths: [source], sourceType: KnowledgeAuditSourceType.Manual });
    await legacy.runBatch(batchId);
    expect(store.getJob(jobIds[0])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
    await coordinator.resumePendingJobs();
    expect(localKnowledge.getState().documents).toHaveLength(1);
    const linkedId = store.getJob(jobIds[0])?.localDocumentId;
    await coordinator.resumePendingJobs();
    expect(store.getJob(jobIds[0])?.localDocumentId).toBe(linkedId);
    expect(localKnowledge.getState().documents).toHaveLength(1);
  });
});
