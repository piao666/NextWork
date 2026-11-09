import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { KnowledgeAuditSourceType, KnowledgeConflictKeepChoice, KnowledgeRelationType } from '../../../shared/knowledgeAudit/constants';
import { LocalKbService } from '../docClassify/localKbService';
import { KnowledgeAuditCoordinator } from './knowledgeAuditCoordinator';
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

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'automatic-knowledge-'));
    db = new Database(':memory:');
    initializeKnowledgeAuditTables(db);
    store = new KnowledgeAuditStore(db);
    library = new LocalKbService({ rootDir: path.join(root, 'library'), getModelConfig: () => null, onChanged: changed });
    coordinator = new KnowledgeAuditCoordinator({
      store, localKnowledge: library, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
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

  test('excluding an admitted historical side removes its local copy but never its source file', async () => {
    const oldPath = write('old.md', 30);
    const old = await run([oldPath]);
    const copy = library.getState().documents[0];
    const fresh = await run([write('new.md', 60)]);
    const relation = relations(fresh.batchId)[0];
    expect(relation.rightIsHistory).toBe(true);
    keep(relation, fresh.jobIds[0]);

    // The excluded admitted side leaves the library; the kept new side is admitted instead.
    expect(library.getState().documents.map((doc) => doc.name)).toEqual(['new.md']);
    expect(fs.existsSync(oldPath)).toBe(true);
    expect(fs.existsSync(copy.filePath)).toBe(false);
    expect(store.getJob(old.jobIds[0])).toBeUndefined();
    expect(store.hasHistoryDocument(old.jobIds[0], 'owner')).toBe(false);
    expect(store.getJob(fresh.jobIds[0])?.localDocumentId).toBe(library.getState().documents[0].id);
  });

  test('keeping the new side of an identical-content duplicate reuses the admitted copy', async () => {
    const first = await run([write('first.md', 30)]);
    const duplicate = await run([write('duplicate.md', 30)]);
    const relation = relations(duplicate.batchId).find((rel) => rel.relationType === KnowledgeRelationType.Duplicate);
    expect(relation).toBeDefined();

    keep(relation!, duplicate.jobIds[0]);

    // Identical duplicates share one library copy: the kept side binds it, nothing is removed.
    expect(library.getState().documents).toHaveLength(1);
    const boundCopy = store.getJob(duplicate.jobIds[0])?.localDocumentId;
    expect(boundCopy).toBe(store.getJob(first.jobIds[0])?.localDocumentId);
    expect(boundCopy).toBe(library.getState().documents[0].id);
  });
});
