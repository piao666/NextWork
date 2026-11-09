import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { isKnowledgeAuditInboxJob, KnowledgeAuditErrorCode, KnowledgeAuditSourceType, KnowledgeAuditStatus, KnowledgeConflictKeepChoice, KnowledgeDecisionAction, KnowledgeJudgeRecommendation, KnowledgeRelationType } from '../../../shared/knowledgeAudit/constants';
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
  const run = async (filePaths: string[], sourceType: KnowledgeAuditSourceType = KnowledgeAuditSourceType.Manual) => {
    const batch = await coordinator.submitBatch({ filePaths, sourceType });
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
    vi.restoreAllMocks();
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

  test.each([KnowledgeAuditSourceType.AgentGenerated, KnowledgeAuditSourceType.AgentModified])(
    'removed unchanged %s output is skipped without errors or recovery retries', async (sourceType) => {
      const source = write('agent.md', '# 水果\n\n苹果很好吃。');
      await run([source], sourceType);
      localKnowledge.removeDocument(localKnowledge.getState().documents[0].id);
      const addFiles = vi.spyOn(localKnowledge, 'addFiles');
      const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const { jobIds } = await run([source], sourceType);
      const job = store.getJob(jobIds[0])!;
      expect(job.errorCode).toBeUndefined();
      expect(job.errorMessage).toBeUndefined();
      expect(job.status).toBe(KnowledgeAuditStatus.Cancelled);
      expect(job.localDocumentId).toBeUndefined();
      expect(isKnowledgeAuditInboxJob(job)).toBe(false);
      expect(changed).toHaveBeenCalledWith({
        jobId: job.jobId, batchId: job.batchId, status: KnowledgeAuditStatus.Cancelled,
      });
      expect(localKnowledge.getState().documents).toHaveLength(0);
      expect(addFiles).toHaveBeenCalledTimes(1);
      expect(errorLog).not.toHaveBeenCalled();

      await coordinator.resumePendingJobs();
      coordinator.reconcileAfterDeletion();
      expect(addFiles).toHaveBeenCalledTimes(1);
      expect(localKnowledge.getState().documents).toHaveLength(0);
      expect(upload).not.toHaveBeenCalled();
      errorLog.mockRestore();
    },
  );

  test.each([KnowledgeAuditSourceType.Manual, KnowledgeAuditSourceType.AgentModified])(
    'a skipped file can be submitted again as %s after manual re-add or content change', async (sourceType) => {
      const source = write('agent.md', '# 水果\n\n苹果很好吃。');
      await run([source], KnowledgeAuditSourceType.AgentGenerated);
      localKnowledge.removeDocument(localKnowledge.getState().documents[0].id);
      const skipped = await run([source], KnowledgeAuditSourceType.AgentGenerated);
      expect(store.getJob(skipped.jobIds[0])?.status).toBe(KnowledgeAuditStatus.Cancelled);

      if (sourceType === KnowledgeAuditSourceType.AgentModified) {
        fs.writeFileSync(source, '# 旅行\n\n这里记录出游的见闻。');
      }
      const { jobIds } = await run([source], sourceType);
      const documents = localKnowledge.getState().documents;
      expect(documents).toHaveLength(1);
      expect(store.getJob(jobIds[0])?.localDocumentId).toBe(documents[0].id);
      expect(fs.readFileSync(documents[0].filePath, 'utf8')).toBe(fs.readFileSync(source, 'utf8'));
      expect(store.getJob(skipped.jobIds[0])?.status).toBe(KnowledgeAuditStatus.Cancelled);
      expect(upload).not.toHaveBeenCalled();
    },
  );

  test('recovery clears legacy admission errors when an unchanged removed file is suppressed', async () => {
    const source = write('agent.md', '# 水果\n\n苹果很好吃。');
    const first = await run([source], KnowledgeAuditSourceType.AgentGenerated);
    localKnowledge.removeDocument(localKnowledge.getState().documents[0].id);
    const job = store.createJob({
      batchId: 'legacy-removed', ownerScope: 'owner', filePath: source, fileName: 'agent.md',
      fileHash: store.getJob(first.jobIds[0])!.fileHash, sourceType: KnowledgeAuditSourceType.AgentGenerated,
    });
    store.updateJob(job.jobId, {
      status: KnowledgeAuditStatus.ReadyForSelection,
      errorCode: KnowledgeAuditErrorCode.LocalAdmissionFailed, errorMessage: 'Previous admission failed.',
    });
    await coordinator.resumePendingJobs();
    expect(store.getJob(job.jobId)).toMatchObject({
      status: KnowledgeAuditStatus.Cancelled, errorCode: undefined, errorMessage: undefined,
    });
    expect(localKnowledge.getState().documents).toHaveLength(0);
  });

  test('explicit admission respects removal even when another source has an identical copy', async () => {
    const content = '# 水果\n\n苹果很好吃。';
    const source = write('agent.md', content);
    await run([source], KnowledgeAuditSourceType.AgentGenerated);
    localKnowledge.removeDocument(localKnowledge.getState().documents[0].id);
    const other = await run([write('other.md', content)]);
    const existingId = store.getJob(other.jobIds[0])!.localDocumentId;
    const job = store.createJob({
      batchId: 'selected-removed', ownerScope: 'owner', filePath: source, fileName: 'agent.md',
      fileHash: createHash('sha256').update(content).digest('hex'), sourceType: KnowledgeAuditSourceType.AgentGenerated,
    });
    store.updateJob(job.jobId, { status: KnowledgeAuditStatus.ReadyForSelection });
    coordinator.setSelection(job.jobId, true);

    const result = await coordinator.addToLocal({ batchId: job.batchId, fileIds: [job.jobId] });
    expect(result.results).toEqual([{ fileId: job.jobId, ok: true, skipped: true }]);
    expect(store.getJob(job.jobId)).toMatchObject({
      status: KnowledgeAuditStatus.Cancelled, selected: false, localDocumentId: undefined, errorCode: undefined,
    });
    expect(localKnowledge.getState().documents.map((doc) => doc.id)).toEqual([existingId]);
    expect(upload).not.toHaveBeenCalled();
  });

  test('ordinary Agent content deduplication still binds the existing copy instead of cancelling', async () => {
    const content = '# 水果\n\n苹果很好吃。';
    const first = await run([write('first.md', content)], KnowledgeAuditSourceType.AgentGenerated);
    const duplicate = await run([write('duplicate.md', content)], KnowledgeAuditSourceType.AgentGenerated);

    // 不同路径、同内容 → 一条「文档重复」阻断关系，等用户选择保留哪一份。
    const relation = store
      .listRelations({ ownerScope: 'owner' })
      .find((rel) => rel.relationType === KnowledgeRelationType.Duplicate);
    expect(relation).toBeDefined();
    expect(store.getJob(duplicate.jobIds[0])?.status).toBe(KnowledgeAuditStatus.AwaitingReview);
    expect(localKnowledge.getState().documents).toHaveLength(1);

    // 用户保留新文档：新任务入库时内容去重绑定到现有副本而非取消任务。
    coordinator.resolveConflictChoice(relation!.relationId, KnowledgeConflictKeepChoice.A);
    expect(localKnowledge.getState().documents).toHaveLength(1);
    expect(store.getJob(duplicate.jobIds[0])).toMatchObject({
      status: KnowledgeAuditStatus.ReadyForSelection,
      localDocumentId: store.getJob(first.jobIds[0])!.localDocumentId,
      errorCode: undefined,
    });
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

  test('a source deleted after selection is removed with its audit facts and relations without blocking the other document', async () => {
    const missing = write('missing.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const available = write('available.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { batchId, jobIds } = await run([missing, available]);
    const relation = store.listRelations({ ownerScope: 'owner', batchId })[0];
    coordinator.resolveRelation(relation.relationId, KnowledgeDecisionAction.KeepBoth);
    for (const jobId of jobIds) coordinator.setSelection(jobId, true);
    fs.unlinkSync(missing);

    const result = await coordinator.addToLocal({ batchId, fileIds: jobIds });
    expect(result.results[0]).toMatchObject({ fileId: jobIds[0], ok: false, errorCode: KnowledgeAuditErrorCode.FileMissing });
    expect(result.results[1]).toEqual({ fileId: jobIds[1], ok: true });
    expect(localKnowledge.getState().documents.map((doc) => doc.name)).toEqual(['available.md']);
    expect(store.getJob(jobIds[0])).toBeUndefined();
    expect(store.listHistoryDocuments({ ownerScope: 'owner' }).map((doc) => doc.fileId)).not.toContain(jobIds[0]);
    expect(store.listRelations({ ownerScope: 'owner', batchId })).toHaveLength(0);
    expect(db.prepare('SELECT * FROM knowledge_audit_actions WHERE job_id = ? OR file_id = ?').all(jobIds[0], jobIds[0])).toHaveLength(0);
    expect(changed).toHaveBeenCalledWith({});
    await coordinator.resumePendingJobs();
    expect(store.getJob(jobIds[0])).toBeUndefined();
    expect(upload).not.toHaveBeenCalled();
  });

  test('a document removed from the local knowledge base clears its audit footprint across owner scopes', async () => {
    const source = write('removed.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { batchId, jobIds } = await run([source]);
    const [jobId] = jobIds;
    const docId = localKnowledge.getState().documents[0].id;
    expect(store.getJob(jobId)?.localDocumentId).toBe(docId);
    // 本地知识库不分账号：别的 owner scope 下也可能有绑定同一文档的入库任务。
    const foreign = store.createJob({
      batchId: 'foreign-batch', ownerScope: 'other-owner', filePath: path.join(root, 'foreign.md'),
      fileName: 'foreign.md', fileHash: '', sourceType: KnowledgeAuditSourceType.Manual,
    });
    store.markAdmitted(foreign.jobId, docId, path.join(root, 'foreign.md'));
    expect(store.listJobsByLocalDocument(docId).map((job) => job.jobId)).toEqual([jobId, foreign.jobId]);

    changed.mockClear();
    coordinator.handleLocalDocumentRemoved(docId);

    expect(store.getJob(jobId)).toBeUndefined();
    expect(store.getJob(foreign.jobId)).toBeUndefined();
    expect(store.listHistoryDocuments({ ownerScope: 'owner' }).map((doc) => doc.fileId)).not.toContain(jobId);
    expect(store.listHistoryDocuments({ ownerScope: 'other-owner' }).map((doc) => doc.fileId)).not.toContain(foreign.jobId);
    expect(store.listJobs({ ownerScope: 'owner' })).toHaveLength(0);
    expect(changed).toHaveBeenCalledWith({ jobId, batchId, status: KnowledgeAuditStatus.Cancelled });
  });

  test('deleting an admitted document from the local knowledge base releases and admits its blocked survivor', async () => {
    const removedContent = '# 规范\n\n生产环境接口超时时间为30秒。';
    const removedSource = write('removed.md', removedContent);
    const { jobIds } = await run([removedSource]);
    const [removedJobId] = jobIds;
    const docId = localKnowledge.getState().documents[0].id;

    const survivorContent = '# 出游\n\n这里记录出游的见闻。';
    const survivorSource = write('survivor.md', survivorContent);
    const survivor = store.createJob({
      batchId: 'survivor-batch', ownerScope: 'owner', filePath: survivorSource, fileName: 'survivor.md',
      fileHash: createHash('sha256').update(survivorContent).digest('hex'), sourceType: KnowledgeAuditSourceType.Manual,
    });
    store.updateJob(survivor.jobId, { status: KnowledgeAuditStatus.ReadyForSelection, localConfirmationRequired: true });
    store.saveRelation({
      relationId: 'rel-removed-survivor', ownerScope: 'owner', batchId: 'survivor-batch',
      jobId: survivor.jobId, leftFileId: removedJobId, rightFileId: survivor.jobId, rightIsHistory: false,
      relationType: KnowledgeRelationType.Contradicts, confidence: 0.9,
      subject: '生产环境接口超时时间', predicate: KnowledgeRelationType.Contradicts,
      recommendation: KnowledgeJudgeRecommendation.RequestConfirmation, leftEvidence: [], rightEvidence: [],
    });

    coordinator.handleLocalDocumentRemoved(docId);

    expect(store.getRelation('rel-removed-survivor')).toBeUndefined();
    expect(store.getJob(survivor.jobId)).toMatchObject({
      status: KnowledgeAuditStatus.ReadyForSelection,
      localConfirmationRequired: false,
      localDocumentId: expect.any(String),
    });
    expect(localKnowledge.getState().documents.map((doc) => doc.name)).toEqual(
      expect.arrayContaining(['removed.md', 'survivor.md']),
    );
  });

  test('choosing none on a new-versus-admitted conflict removes the admitted copy from the library', async () => {
    const oldSource = write('old.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const oldRun = await run([oldSource]);
    const oldDocuments = localKnowledge.getState().documents;
    expect(oldDocuments).toHaveLength(1);
    const oldCopyPath = oldDocuments[0].filePath;

    const newSource = write('new.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { batchId, jobIds } = await run([newSource]);
    expect(store.getJob(jobIds[0])).toMatchObject({
      status: KnowledgeAuditStatus.AwaitingReview, localConfirmationRequired: true,
    });
    const relation = store.listRelations({ ownerScope: 'owner', batchId })[0];
    expect(relation).toMatchObject({ rightIsHistory: true, rightFileName: 'old.md' });

    expect(coordinator.resolveConflictChoice(relation.relationId, KnowledgeConflictKeepChoice.None))
      .toEqual({ success: true });

    // The new pending task and the admitted copy both leave; sources on disk stay untouched.
    expect(localKnowledge.getState().documents).toHaveLength(0);
    expect(fs.existsSync(oldCopyPath)).toBe(false);
    expect(store.getJob(oldRun.jobIds[0])).toBeUndefined();
    expect(store.getJob(jobIds[0])).toBeUndefined();
    expect(store.listHistoryDocuments({ ownerScope: 'owner' })).toHaveLength(0);
    expect(store.listRelations({ ownerScope: 'owner' })).toHaveLength(0);
    expect(fs.readFileSync(oldSource, 'utf8')).toBeTruthy();
    expect(fs.readFileSync(newSource, 'utf8')).toBeTruthy();
  });

  test('keeping the new side supersedes the admitted copy: old leaves the library, new is admitted', async () => {
    const oldSource = write('old.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    await run([oldSource]);
    const newSource = write('new.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { batchId, jobIds } = await run([newSource]);
    const relation = store.listRelations({ ownerScope: 'owner', batchId })[0];

    expect(coordinator.resolveConflictChoice(relation.relationId, KnowledgeConflictKeepChoice.A))
      .toEqual({ success: true });

    const documents = localKnowledge.getState().documents;
    expect(documents.map((doc) => doc.name)).toEqual(['new.md']);
    expect(store.getJob(jobIds[0])).toMatchObject({
      status: KnowledgeAuditStatus.ReadyForSelection,
      localDocumentId: documents[0].id,
      localConfirmationRequired: false,
    });
    expect(store.listHistoryDocuments({ ownerScope: 'owner' }).map((doc) => doc.fileName)).toEqual(['new.md']);
    expect(store.listRelations({ ownerScope: 'owner' })).toHaveLength(0);
    expect(fs.readFileSync(newSource, 'utf8')).toBeTruthy();
    expect(fs.readFileSync(oldSource, 'utf8')).toBeTruthy();
  });

  test('an uploaded admitted document excluded by a choice is removed locally only', async () => {
    const oldSource = write('old.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const oldRun = await run([oldSource]);
    const oldJob = store.getJob(oldRun.jobIds[0])!;
    store.markUploaded(oldJob.jobId, 'tianwen-doc-1');
    const oldCopyPath = localKnowledge.getState().documents[0].filePath;

    const newSource = write('new.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { batchId, jobIds } = await run([newSource]);
    const relation = store.listRelations({ ownerScope: 'owner', batchId })[0];

    expect(coordinator.resolveConflictChoice(relation.relationId, KnowledgeConflictKeepChoice.None))
      .toEqual({ success: true });

    // Cloud side has no delete path by design: the copy is removed locally, records are cleaned.
    expect(localKnowledge.getState().documents).toHaveLength(0);
    expect(fs.existsSync(oldCopyPath)).toBe(false);
    expect(store.getJob(oldJob.jobId)).toBeUndefined();
    expect(store.getJob(jobIds[0])).toBeUndefined();
    expect(upload).not.toHaveBeenCalled();
  });

  test('keeping the new side of a conflict with a refreshed, uploaded admitted document removes it and its facts', async () => {
    // 复现 X项目报价2 线上报现场：文档已上传、内容更新过 → 事实行是 kref 身份。
    // 与新文档冲突后选择保留新文档：旧文档必须离开本地库、kref 事实行与关系
    // 一并清空（契约：删除本地与缓存事实）；云端那份不动。
    const oldSource = write('old.md', '# 规范\n\n接口超时时间为30秒。');
    const oldRun = await run([oldSource]);
    store.markUploaded(oldRun.jobIds[0], 'tianwen-doc-1'); // 已上传：云端有这份
    const oldCopyPath = localKnowledge.getState().documents[0].filePath;
    const previousRow = store.findHistoryDocumentByPath('owner', oldCopyPath)!;
    // 模拟更新语义的事实重提取：行换成 kref 身份，上传状态与句柄结转。
    store.saveLocalDocument({
      fileId: 'kref-old', ownerScope: 'owner',
      filePath: previousRow.filePath, fileName: previousRow.fileName,
      fileHash: previousRow.fileHash, knowledge: previousRow.knowledge,
      uploaded: true, tianwenDocumentId: 'tianwen-doc-1', uploadedFileHash: previousRow.fileHash,
    });
    store.deleteHistoryFootprints([previousRow.fileId], 'owner');
    expect(store.findHistoryDocumentByPath('owner', oldCopyPath)?.fileId).toBe('kref-old');

    const newSource = write('new.md', '# 规范\n\n接口超时时间为60秒。');
    const { batchId } = await run([newSource]);
    const relation = store.listRelations({ ownerScope: 'owner', batchId })[0];
    expect(relation).toMatchObject({ rightFileId: 'kref-old', rightIsHistory: true });

    expect(coordinator.resolveConflictChoice(relation.relationId, KnowledgeConflictKeepChoice.A))
      .toEqual({ success: true });

    // 契约兑现：旧文档离开本地库、kref 事实行与关系清空；新文档入库待上传。
    expect(localKnowledge.getState().documents.map((doc) => doc.name)).toEqual(['new.md']);
    expect(fs.existsSync(oldCopyPath)).toBe(false);
    expect(store.findHistoryDocumentByPath('owner', oldCopyPath)).toBeUndefined();
    expect(store.getJob(oldRun.jobIds[0])).toBeUndefined();
    expect(store.listRelations({ ownerScope: 'owner' })).toHaveLength(0);
    expect(upload).not.toHaveBeenCalled();
  });

  test('missing peers are pruned before admitting the first selected survivor', async () => {
    const available = write('available.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const missing = write('missing.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { batchId, jobIds } = await run([available, missing]);
    for (const jobId of jobIds) coordinator.setSelection(jobId, true);
    fs.unlinkSync(missing);

    const result = await coordinator.addToLocal({ batchId, fileIds: jobIds });
    expect(result.results[0]).toEqual({ fileId: jobIds[0], ok: true });
    expect(result.results[1]).toMatchObject({ fileId: jobIds[1], errorCode: KnowledgeAuditErrorCode.FileMissing });
    expect(store.getJob(jobIds[1])).toBeUndefined();
    expect(localKnowledge.getState().documents.map((doc) => doc.name)).toEqual(['available.md']);
  });

  test('recovery prunes missing review jobs and automatically admits their now-unblocked peers', async () => {
    const missing = write('missing.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const available = write('available.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { jobIds } = await run([missing, available]);
    fs.unlinkSync(missing);

    await coordinator.resumePendingJobs();
    expect(store.getJob(jobIds[0])).toBeUndefined();
    expect(store.getJob(jobIds[1])).toMatchObject({
      status: KnowledgeAuditStatus.ReadyForSelection, localConfirmationRequired: false, localDocumentId: expect.any(String),
    });
    expect(localKnowledge.getState().documents.map((doc) => doc.name)).toEqual(['available.md']);
    expect(coordinator.pruneMissingJobs()).toEqual(new Set());
  });

  test('bulk pruning and releasing survivors emit a single inbox invalidation', async () => {
    const missing = write('missing.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const available = write('available.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { jobIds } = await run([missing, available]);
    fs.unlinkSync(missing);
    for (let index = 0; index < 20; index += 1) {
      store.createJob({
        batchId: 'gone-folder', ownerScope: 'owner', filePath: path.join(root, `gone-${index}.md`),
        fileName: `gone-${index}.md`, fileHash: '', sourceType: KnowledgeAuditSourceType.Manual,
      });
    }
    changed.mockClear();

    expect(coordinator.pruneMissingJobs().size).toBe(21);
    expect(store.getJob(jobIds[1])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
    // One notification for the entire removal sweep, plus the actual survivor admission.
    expect(changed.mock.calls.filter(([event]) => !event.jobId)).toEqual([[{}]]);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(coordinator.pruneMissingJobs().size).toBe(0);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  test('pruning is scoped to the owner and requested batch, even without a local knowledge service', () => {
    const create = (ownerScope: string, batchId: string) => store.createJob({
      ownerScope, batchId, filePath: path.join(root, 'gone.md'), fileName: 'gone.md', fileHash: '',
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    const own = create('owner', 'batch');
    const foreign = create('other-owner', 'batch');
    const otherBatch = create('owner', 'other-batch');
    const legacy = new KnowledgeAuditCoordinator({
      store, getOwnerScope: () => 'owner', getTianwenConfig: () => undefined,
      uploadFileToKb: upload, notifyChanged: changed,
    });

    expect(legacy.pruneMissingJobs('batch')).toEqual(new Set([own.jobId]));
    expect(store.getJob(foreign.jobId)).toEqual(foreign);
    expect(store.getJob(otherBatch.jobId)).toEqual(otherBatch);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(legacy.pruneMissingJobs('batch')).toEqual(new Set());
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test.each(['EACCES', 'EPERM', 'EIO'])('a %s error is not treated as a deleted source', (code) => {
    const job = store.createJob({
      batchId: 'batch', ownerScope: 'owner', filePath: path.join(root, 'unavailable.md'),
      fileName: 'unavailable.md', fileHash: '', sourceType: KnowledgeAuditSourceType.Manual,
    });
    vi.spyOn(fs, 'statSync').mockImplementation(() => { throw Object.assign(new Error('Unavailable'), { code }); });
    expect(coordinator.pruneMissingJobs()).toEqual(new Set());
    expect(store.getJob(job.jobId)).toEqual(job);
    expect(changed).not.toHaveBeenCalled();
  });

  test('a source disappearing during the admission read is pruned rather than left as a failed job', async () => {
    const content = '# 文档\n\n内容。';
    const source = write('race.md', content);
    const job = store.createJob({
      batchId: 'race', ownerScope: 'owner', filePath: source, fileName: 'race.md',
      fileHash: createHash('sha256').update(content).digest('hex'), sourceType: KnowledgeAuditSourceType.Manual,
    });
    store.updateJob(job.jobId, { status: KnowledgeAuditStatus.ReadyForSelection });
    coordinator.setSelection(job.jobId, true);
    const readFile = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation((...args) => {
      if (args[0] === source) fs.unlinkSync(source);
      return Reflect.apply(readFile, fs, args);
    });

    const result = await coordinator.addToLocal({ batchId: job.batchId, fileIds: [job.jobId] });
    expect(result.results[0]).toMatchObject({ ok: false, errorCode: KnowledgeAuditErrorCode.FileMissing });
    expect(store.getJob(job.jobId)).toBeUndefined();
    expect(localKnowledge.getState().documents).toHaveLength(0);
  });

  test('a source whose parent directory was replaced by a file is pruned', () => {
    const source = write('folder/note.md', '# 文档');
    const job = store.createJob({
      batchId: 'batch', ownerScope: 'owner', filePath: source, fileName: 'note.md', fileHash: '',
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    fs.rmSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(path.dirname(source), 'no longer a directory');
    expect(coordinator.pruneMissingJobs()).toEqual(new Set([job.jobId]));
    expect(store.getJob(job.jobId)).toBeUndefined();
  });

  test('admitted, uploaded and actively uploading jobs are preserved even when sources disappear', async () => {
    const admittedSource = write('admitted.md', '# 水果\n\n苹果很好吃。');
    const admitted = await run([admittedSource]);
    const admittedJob = store.getJob(admitted.jobIds[0])!;
    const create = () => store.createJob({
      batchId: 'cloud', ownerScope: 'owner', filePath: path.join(root, 'gone.md'), fileName: 'gone.md', fileHash: '',
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    const uploaded = create();
    store.markUploaded(uploaded.jobId, 'cloud');
    const uploading = create();
    store.updateJob(uploading.jobId, { status: KnowledgeAuditStatus.Uploading });
    fs.unlinkSync(admittedSource);

    expect(coordinator.pruneMissingJobs()).toEqual(new Set());
    expect(store.getJob(admittedJob.jobId)).toEqual(admittedJob);
    expect(store.hasHistoryDocument(admittedJob.jobId, 'owner')).toBe(true);
    expect(store.getJob(uploaded.jobId)?.uploaded).toBe(true);
    expect(store.getJob(uploading.jobId)?.status).toBe(KnowledgeAuditStatus.Uploading);
  });

  test('deleting the other side releases the surviving document instead of stranding it in review', async () => {
    const a = write('a.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const b = write('b.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const { jobIds } = await run([a, b]);
    store.deleteJob(jobIds[0], 'owner');
    coordinator.reconcileAfterDeletion();
    expect(store.getJob(jobIds[1])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
    expect(store.getJob(jobIds[1])?.localConfirmationRequired).toBe(false);
    expect(localKnowledge.getState().documents.map((doc) => doc.name)).toEqual(['b.md']);
    expect(isKnowledgeAuditInboxJob(store.getJob(jobIds[1])!)).toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });

  test('atomic exclusion replaces sequential bulk deletion and never admits a peer between deletes', async () => {
    const { batchId, jobIds } = await run([
      write('a.md', '# 规范\n\n生产环境接口超时时间为30秒。'),
      write('b.md', '# 规范\n\n生产环境接口超时时间为60秒。'),
    ]);
    for (const jobId of jobIds) coordinator.setSelection(jobId, true);
    const relation = store.listRelations({ ownerScope: 'owner', batchId })[0];
    coordinator.resolveConflictChoice(relation.relationId, KnowledgeConflictKeepChoice.None);
    expect(jobIds.every((jobId) => !store.getJob(jobId))).toBe(true);
    await coordinator.resumePendingJobs();
    expect(localKnowledge.getState().documents).toHaveLength(0);
  });

  test('legacy keep-neither decisions need explicit reconfirmation, then remain excluded after recovery', async () => {
    const { batchId, jobIds } = await run([
      write('a.md', '# 规范\n\n生产环境接口超时时间为30秒。'),
      write('b.md', '# 规范\n\n生产环境接口超时时间为60秒。'),
    ]);
    const relation = store.listRelations({ ownerScope: 'owner', batchId })[0];
    coordinator.resolveRelation(relation.relationId, KnowledgeDecisionAction.Excluded);
    await coordinator.resumePendingJobs();
    expect(localKnowledge.getState().documents).toHaveLength(0);
    coordinator.resolveConflictChoice(relation.relationId, KnowledgeConflictKeepChoice.None);
    await coordinator.resumePendingJobs();
    expect(localKnowledge.getState().documents).toHaveLength(0);
    expect(jobIds.every((jobId) => !store.getJob(jobId))).toBe(true);
  });

  test('resubmitting a changed original updates the admitted copy in place and requires a re-audit before upload', async () => {
    const source = write('note.md', '# 水果\n\n苹果很好吃。');
    const first = await run([source]);
    const copyBefore = localKnowledge.getState().documents[0];
    const copyPath = copyBefore.filePath;
    fs.writeFileSync(source, '# 旅行\n\n这里记录出游的见闻。');
    // 更新语义：命中已入库文档的来源文件且内容已变化 → 不再新建冲突检测任务，
    // 库内副本就地更新（文档身份与分类不变），提交以 updatedCount 计数返回。
    const second = await run([source]);
    expect(second.batchId).toBe('');
    expect(second.jobIds).toEqual([]);
    expect(second.updatedCount).toBe(1);
    expect(second.skippedCount).toBe(0);
    const copyAfter = localKnowledge.getState().documents[0];
    expect(copyAfter.id).toBe(copyBefore.id);
    expect(fs.readFileSync(copyAfter.filePath, 'utf8')).toBe('# 旅行\n\n这里记录出游的见闻。');
    expect(store.getJob(first.jobIds[0])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);

    // 旧任务的放行哈希是新内容更新前的字节：上传会被门禁拦下（HashChanged）。
    coordinator.setSelection(first.jobIds[0], true);
    const blocked = await coordinator.uploadSelected({ batchId: first.batchId, fileIds: first.jobIds });
    expect(blocked.results[0]).toMatchObject({ ok: false, errorCode: KnowledgeAuditErrorCode.HashChanged });
    expect(upload).not.toHaveBeenCalled();

    // 用户再次解析（提交库内副本）→ 重走冲突检测通过后上传新内容。
    const reaudit = await run([copyPath]);
    expect(reaudit.jobIds).toHaveLength(1);
    coordinator.setSelection(reaudit.jobIds[0], true);
    const result = await coordinator.uploadSelected({ batchId: reaudit.batchId, fileIds: reaudit.jobIds });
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

  test('unchanged admitted sources are skipped before creating tasks and preserve their history', async () => {
    const source = write('04-prod-timeout-v1.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const first = await run([source]);
    const originalJob = store.getJob(first.jobIds[0]);
    const history = store.listHistoryDocuments({ ownerScope: 'owner', knowledgeBaseId: 'kb' });
    const result = await coordinator.submitBatch({ filePaths: [source], sourceType: KnowledgeAuditSourceType.Manual });
    expect(result).toEqual({ batchId: '', jobIds: [], skippedCount: 1 });
    expect(store.listJobs({ ownerScope: 'owner' })).toHaveLength(1);
    expect(store.getJob(first.jobIds[0])).toEqual(originalJob);
    expect(store.listHistoryDocuments({ ownerScope: 'owner', knowledgeBaseId: 'kb' })).toEqual(history);
    expect(localKnowledge.getState().documents).toHaveLength(1);
    expect(upload).not.toHaveBeenCalled();
  });

  test('new batch files still compare against each other and against the skipped file as history', async () => {
    const source = write('04-prod-timeout-v1.md', '# 规范\n\n生产环境接口超时时间为30秒。');
    const original = await run([source]);
    const v2 = write('05-prod-timeout-v2.md', '# 规范\n\n生产环境接口超时时间为60秒。');
    const v3 = write('06-prod-timeout-v3.md', '# 规范\n\n生产环境接口超时时间为90秒。');
    const next = await run([source, v2, v3]);
    expect(next.skippedCount).toBe(1);
    expect(next.jobIds).toHaveLength(2);
    expect(store.listJobs({ ownerScope: 'owner', batchId: next.batchId }).map((job) => job.fileName))
      .toEqual(['05-prod-timeout-v2.md', '06-prod-timeout-v3.md']);
    const relations = store.listRelations({ ownerScope: 'owner', batchId: next.batchId });
    expect(relations.some((rel) => !rel.rightIsHistory)).toBe(true);
    expect(relations.filter((rel) => rel.rightIsHistory).map((rel) => rel.rightFileId))
      .toEqual([original.jobIds[0], original.jobIds[0]]);
    expect(store.listJobs({ ownerScope: 'owner' })).toHaveLength(3);
  });

  test('an all-skipped submission never runs another pending batch', async () => {
    const source = write('admitted.md', '# 内容\n\n已有文档。');
    await run([source]);
    const pending = await coordinator.submitBatch({
      filePaths: [write('pending.md', '# 另外内容\n\n待检测文档。')], sourceType: KnowledgeAuditSourceType.Manual,
    });
    const skipped = await run([source]);
    expect(skipped.batchId).toBe('');
    expect(store.getJob(pending.jobIds[0])?.status).toBe(KnowledgeAuditStatus.Pending);
  });

  test('same-path pending files are not considered successfully admitted', async () => {
    const source = write('pending.md', '# 内容\n\n待检测文档。');
    await coordinator.submitBatch({ filePaths: [source], sourceType: KnowledgeAuditSourceType.Manual });
    const next = await run([source]);
    expect(next.jobIds).toHaveLength(1);
    expect(next.skippedCount).toBe(0);
  });

  test.each([false, true])('a damaged or missing local copy is repaired from the source instead of re-auditing (missing=%s)', async (missing) => {
    // 新语义：副本是「来源事实内容的本地落地」，副本漂移/缺失 = 损坏态 →
    // 更新分支用源内容覆盖/重建副本，静默修复，不再重跑一轮全量检测。
    const source = write('source.md', '# 内容\n\n已有文档。');
    const admitted = await run([source]);
    expect(admitted.jobIds).toHaveLength(1);
    const copyPath = localKnowledge.getState().documents[0].filePath;
    if (missing) fs.unlinkSync(copyPath);
    else fs.writeFileSync(copyPath, '# 已被外部修改的本地副本');
    const next = await run([source]);
    expect(next.batchId).toBe('');
    expect(next.jobIds).toEqual([]);
    // 修复属于“内容变更”一类：副本被覆盖/重建，如实报“已更新”而非“未变跳过”。
    expect(next.updatedCount).toBe(1);
    expect(next.skippedCount).toBe(0);
    expect(fs.readFileSync(copyPath, 'utf8')).toBe('# 内容\n\n已有文档。');
  });

  test('changing only modification time does not prevent the unchanged source from being skipped', async () => {
    const source = write('time.md', '# 内容\n\n没有变化。');
    await run([source]);
    fs.utimesSync(source, new Date(), new Date(Date.now() + 60_000));
    expect((await run([source])).jobIds).toEqual([]);
  });

  test('a removed local copy can still be manually re-added', async () => {
    const source = write('removed.md', '# 内容\n\n没有变化。');
    await run([source]);
    localKnowledge.removeDocument(localKnowledge.getState().documents[0].id);
    const next = await run([source]);
    expect(next.jobIds).toHaveLength(1);
    expect(next.skippedCount).toBe(0);
    expect(localKnowledge.getState().documents).toHaveLength(1);
  });

  test('same path and hash are not skipped across owners or knowledge base scopes', async () => {
    const source = write('scope.md', '# 内容\n\n没有变化。');
    await run([source]);
    for (const [owner, kbId, tenantId] of [['other-owner', 'kb', undefined], ['owner', 'other-kb', undefined], ['owner', 'kb', 2]] as const) {
      const other = new KnowledgeAuditCoordinator({
        store, localKnowledge, getOwnerScope: () => owner,
        getTianwenConfig: () => ({ apiKey: 'test', kbId, tianwenTenantId: tenantId }),
        uploadFileToKb: upload, notifyChanged: changed,
      });
      const next = await other.submitBatch({ filePaths: [source], sourceType: KnowledgeAuditSourceType.Manual });
      expect(next.jobIds).toHaveLength(1);
      expect(next.skippedCount).toBe(0);
    }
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
    expect(again.jobIds).toEqual([]);
    expect(again.skippedCount).toBe(1);
    expect(store.getJob(jobIds[0])?.localDocumentId).toBeDefined();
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
