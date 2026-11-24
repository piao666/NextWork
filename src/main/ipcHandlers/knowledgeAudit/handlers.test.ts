import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  KnowledgeAuditErrorCode,
  KnowledgeAuditIpc,
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
  KnowledgeConflictKeepChoice,
  KnowledgeDecisionAction,
  KnowledgeJudgeRecommendation,
  KnowledgeRelationType,
} from '../../../shared/knowledgeAudit/constants';
import type { KnowledgeAuditCoordinator } from '../../libs/knowledgeAudit/knowledgeAuditCoordinator';
import {
  type CreateJobInput,
  initializeKnowledgeAuditTables,
  KnowledgeAuditStore,
  type SaveRelationInput,
} from '../../libs/knowledgeAudit/localKnowledgeStore';
import { registerKnowledgeAuditHandlers } from './handlers';

const { handle, send, secondSend, destroyedSend, getAllWindows } = vi.hoisted(() => ({
  handle: vi.fn(), send: vi.fn(), secondSend: vi.fn(), destroyedSend: vi.fn(), getAllWindows: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle },
  BrowserWindow: { getAllWindows },
}));

function getHandler(channel: KnowledgeAuditIpc) {
  const handler = handle.mock.calls.find(([registeredChannel]) => registeredChannel === channel)?.[1];
  expect(handler).toBeTypeOf('function');
  return handler;
}

describe('knowledge audit handlers', () => {
  let db: Database.Database;
  let store: KnowledgeAuditStore;

  function createJob(overrides: Partial<CreateJobInput> = {}) {
    return store.createJob({
      batchId: 'batch', ownerScope: 'owner', filePath: '/test.md', fileName: 'test.md',
      fileHash: '', sourceType: KnowledgeAuditSourceType.Manual, ...overrides,
    });
  }

  function saveRelation(leftJobId: string, rightJobId: string, overrides: Partial<SaveRelationInput> = {}) {
    store.saveRelation({
      relationId: 'relation', batchId: 'batch', ownerScope: 'owner', jobId: leftJobId,
      leftFileId: leftJobId, rightFileId: rightJobId, rightIsHistory: false, rightFileName: 'right.md',
      relationType: KnowledgeRelationType.Contradicts, confidence: 0.9,
      subject: 'subject', predicate: 'predicate', recommendation: KnowledgeJudgeRecommendation.RequestConfirmation,
      leftEvidence: [], rightEvidence: [], ...overrides,
    });
  }

  beforeEach(() => {
    db = new Database(':memory:');
    initializeKnowledgeAuditTables(db);
    store = new KnowledgeAuditStore(db);
    getAllWindows.mockReturnValue([
      { isDestroyed: () => false, webContents: { send } },
      { isDestroyed: () => true, webContents: { send: destroyedSend } },
      { isDestroyed: () => false, webContents: { send: secondSend } },
    ]);
    registerKnowledgeAuditHandlers({
      getCoordinator: () => null, getAuditStore: () => store, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
    });
  });

  afterEach(() => {
    db.close();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  function registerWithAutoUpload(autoUpload: boolean): { submitBatch: ReturnType<typeof vi.fn>; runBatch: ReturnType<typeof vi.fn> } {
    const submitBatch = vi.fn().mockResolvedValue({ batchId: 'batch', jobIds: [] });
    const runBatch = vi.fn().mockResolvedValue(undefined);
    handle.mockClear();
    registerKnowledgeAuditHandlers({
      getCoordinator: () => ({ submitBatch, runBatch } as unknown as KnowledgeAuditCoordinator),
      getAuditStore: () => store, getOwnerScope: () => 'owner',
      getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb', autoUpload }),
    });
    return { submitBatch, runBatch };
  }

  test('auto-collect off: chat attachments and agent files are not submitted, manual adds still are', async () => {
    const { submitBatch } = registerWithAutoUpload(false);

    // 聊天附件（Submit）与 agent 产出（AgentGenerated）的自动收集入口被关闭。
    expect(await getHandler(KnowledgeAuditIpc.Submit)({}, '/chat.md')).toEqual({ batchId: '', jobIds: [] });
    expect(await getHandler(KnowledgeAuditIpc.SubmitBatch)({}, {
      filePaths: ['/agent.md'], sourceType: KnowledgeAuditSourceType.AgentGenerated,
    })).toEqual({ batchId: '', jobIds: [] });
    expect(submitBatch).not.toHaveBeenCalled();

    // 手动「添加文档」不受开关影响。
    await getHandler(KnowledgeAuditIpc.SubmitBatch)({}, {
      filePaths: ['/manual.md'], sourceType: KnowledgeAuditSourceType.Manual,
    });
    expect(submitBatch).toHaveBeenCalledWith(
      { filePaths: ['/manual.md'], sourceType: KnowledgeAuditSourceType.Manual },
      { force: undefined },
    );
  });

  test('auto-collect on (default): chat attachments are submitted to the audit', async () => {
    const { submitBatch } = registerWithAutoUpload(true);

    await getHandler(KnowledgeAuditIpc.Submit)({}, '/chat.md');
    expect(submitBatch).toHaveBeenCalledWith({
      filePaths: ['/chat.md'], sourceType: KnowledgeAuditSourceType.Manual,
    });
  });

  test('listing prunes missing sources before reading jobs and their blocking relations', () => {
    const missing = createJob({ fileName: 'missing.md' });
    const available = createJob({ fileName: 'available.md' });
    saveRelation(missing.jobId, available.jobId);
    const pruneMissingJobs = vi.fn((batchId?: string) => {
      expect(batchId).toBe('batch');
      store.deleteJob(missing.jobId, 'owner');
      return new Set([missing.jobId]);
    });
    handle.mockClear();
    registerKnowledgeAuditHandlers({
      getCoordinator: () => ({ pruneMissingJobs } as unknown as KnowledgeAuditCoordinator),
      getAuditStore: () => store, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
    });

    const jobs = getHandler(KnowledgeAuditIpc.List)({}, { batchId: 'batch' });
    expect(pruneMissingJobs).toHaveBeenCalledExactlyOnceWith('batch');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ jobId: available.jobId, hasUnresolvedBlocking: false });
  });

  test('deleting a job notifies the directory badge subscribers immediately', () => {
    const job = createJob();
    expect(getHandler(KnowledgeAuditIpc.DeleteJob)({}, job.jobId)).toEqual({ success: true });
    expect(store.listJobs({ ownerScope: 'owner' })).toHaveLength(0);
    const payload = { jobId: job.jobId, batchId: job.batchId, status: KnowledgeAuditStatus.Cancelled };
    expect(send).toHaveBeenCalledExactlyOnceWith(KnowledgeAuditIpc.Changed, payload);
    expect(secondSend).toHaveBeenCalledExactlyOnceWith(KnowledgeAuditIpc.Changed, payload);
    expect(destroyedSend).not.toHaveBeenCalled();
  });

  test('cancelling a job persists the status and immediately notifies every live window', () => {
    const job = createJob();
    expect(getHandler(KnowledgeAuditIpc.Cancel)({}, job.jobId)).toEqual({ success: true });
    expect(store.getJob(job.jobId)?.status).toBe(KnowledgeAuditStatus.Cancelled);
    const payload = { jobId: job.jobId, batchId: job.batchId, status: KnowledgeAuditStatus.Cancelled };
    expect(send).toHaveBeenCalledExactlyOnceWith(KnowledgeAuditIpc.Changed, payload);
    expect(secondSend).toHaveBeenCalledExactlyOnceWith(KnowledgeAuditIpc.Changed, payload);
    expect(destroyedSend).not.toHaveBeenCalled();
  });

  test.each([KnowledgeAuditIpc.DeleteJob, KnowledgeAuditIpc.Cancel])('%s does not modify or notify unauthorized or nonexistent jobs', (channel) => {
    const foreignJob = createJob({ ownerScope: 'other-owner' });
    const handler = getHandler(channel);
    expect(handler({}, foreignJob.jobId)).toMatchObject({ success: false });
    expect(handler({}, 'missing-job')).toMatchObject({ success: false });
    expect(store.getJob(foreignJob.jobId)).toEqual(foreignJob);
    expect(send).not.toHaveBeenCalled();
    expect(secondSend).not.toHaveBeenCalled();
  });

  test.each([KnowledgeAuditIpc.DeleteJob, KnowledgeAuditIpc.Cancel])('%s does not notify when the store is unavailable', (channel) => {
    handle.mockClear();
    registerKnowledgeAuditHandlers({
      getCoordinator: () => null, getAuditStore: () => null, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
    });
    expect(getHandler(channel)({}, 'missing-job')).toMatchObject({ success: false });
    expect(send).not.toHaveBeenCalled();
  });

  test('a failed deletion does not publish a change', () => {
    const job = createJob();
    vi.spyOn(store, 'deleteJob').mockReturnValue(false);
    expect(getHandler(KnowledgeAuditIpc.DeleteJob)({}, job.jobId)).toEqual({ success: false });
    expect(send).not.toHaveBeenCalled();
  });

  test('only a successful deletion reconciles remaining jobs, after removing relations', () => {
    const left = createJob({ fileName: 'left.md' });
    const right = createJob({ fileName: 'right.md' });
    const foreign = createJob({ ownerScope: 'other-owner' });
    saveRelation(left.jobId, right.jobId);
    const reconcileAfterDeletion = vi.fn(() => {
      expect(store.getJob(left.jobId)).toBeUndefined();
      expect(store.listRelations({ ownerScope: 'owner', batchId: left.batchId })).toEqual([]);
    });
    const coordinator = { reconcileAfterDeletion } as unknown as KnowledgeAuditCoordinator;
    handle.mockClear();
    registerKnowledgeAuditHandlers({
      getCoordinator: () => coordinator, getAuditStore: () => store, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
    });
    const deleteJob = getHandler(KnowledgeAuditIpc.DeleteJob);
    expect(deleteJob({}, foreign.jobId)).toEqual({ success: false });
    expect(deleteJob({}, 'missing-job')).toEqual({ success: false });
    expect(getHandler(KnowledgeAuditIpc.Cancel)({}, right.jobId)).toEqual({ success: true });
    const failedDelete = vi.spyOn(store, 'deleteJob').mockReturnValue(false);
    expect(deleteJob({}, left.jobId)).toEqual({ success: false });
    expect(reconcileAfterDeletion).not.toHaveBeenCalled();
    failedDelete.mockRestore();

    expect(deleteJob({}, left.jobId)).toEqual({ success: true });
    expect(reconcileAfterDeletion).toHaveBeenCalledExactlyOnceWith();
    expect(deleteJob({}, left.jobId)).toEqual({ success: false });
    expect(reconcileAfterDeletion).toHaveBeenCalledTimes(1);
  });

  test('a conflict choice uses the atomic resolver rather than the legacy selection flow', async () => {
    const resolveConflictChoice = vi.fn(() => ({ success: true }));
    const resolveRelation = vi.fn();
    const coordinator = { resolveConflictChoice, resolveRelation } as unknown as KnowledgeAuditCoordinator;
    handle.mockClear();
    registerKnowledgeAuditHandlers({
      getCoordinator: () => coordinator, getAuditStore: () => store, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
    });
    const result = await getHandler(KnowledgeAuditIpc.Resolve)({}, {
      relationId: 'relation', action: KnowledgeDecisionAction.KeepBoth, choice: KnowledgeConflictKeepChoice.Both,
    });
    expect(result).toEqual({ success: true });
    expect(resolveConflictChoice).toHaveBeenCalledExactlyOnceWith('relation', KnowledgeConflictKeepChoice.Both, undefined);
    expect(resolveRelation).not.toHaveBeenCalled();
  });

  test('retry creates a fresh audit identity instead of reusing resolved keep choices', async () => {
    const left = createJob({ filePath: '/left.md', fileName: 'left.md' });
    const right = createJob({ filePath: '/right.md', fileName: 'right.md' });
    saveRelation(left.jobId, right.jobId);
    store.resolveRelation('relation', KnowledgeDecisionAction.KeepBoth, undefined, KnowledgeConflictKeepChoice.Both);
    store.updateJob(left.jobId, { status: KnowledgeAuditStatus.ReadyForSelection, errorCode: KnowledgeAuditErrorCode.HashChanged });
    const replacement = createJob({ batchId: 'fresh', filePath: left.filePath });
    const submitBatch = vi.fn().mockResolvedValue({ batchId: replacement.batchId, jobIds: [replacement.jobId] });
    const runBatch = vi.fn(async () => {
      expect(store.getRelation('relation')).toBeDefined();
    });
    const reconcileAfterDeletion = vi.fn(() => expect(store.getRelation('relation')).toBeUndefined());
    const coordinator = { submitBatch, runBatch, reconcileAfterDeletion } as unknown as KnowledgeAuditCoordinator;
    handle.mockClear();
    registerKnowledgeAuditHandlers({
      getCoordinator: () => coordinator, getAuditStore: () => store, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
    });
    expect(await getHandler(KnowledgeAuditIpc.Retry)({}, left.jobId)).toEqual({ success: true });
    expect(submitBatch).toHaveBeenCalledWith({ filePaths: [left.filePath], sourceType: left.sourceType });
    expect(store.getJob(left.jobId)).toBeUndefined();
    expect(store.getRelation('relation')).toBeUndefined();
    expect(store.getJob(replacement.jobId)?.status).toBe(KnowledgeAuditStatus.Pending);
    expect(runBatch).toHaveBeenCalledWith(replacement.batchId);
    expect(reconcileAfterDeletion).toHaveBeenCalledOnce();
    expect(store.getJob(right.jobId)).toBeDefined();
  });

  test('getting the right-side job preserves the actual left-side file name', () => {
    const left = createJob({ fileName: 'left.md' });
    const right = createJob({ fileName: 'right.md' });
    saveRelation(left.jobId, right.jobId);
    expect(getHandler(KnowledgeAuditIpc.Get)({}, right.jobId)).toMatchObject({
      hasUnresolvedBlocking: true,
      relations: [{ leftFileName: 'left.md', rightFileName: 'right.md' }],
    });
  });

  test('both jobs expose identical names, evidence and decision targets after mirrored comparison', () => {
    const v1 = createJob({ fileName: '07-project-plan-v1.md' });
    const v2 = createJob({ fileName: '08-project-plan-v2.md' });
    const firstText = '项目上线时间为2026年12月1日';
    const secondText = '因资源排期调整，项目上线时间调整为2026年12月15日';
    saveRelation(v1.jobId, v2.jobId, {
      rightFileName: v2.fileName, leftEvidence: [{ text: firstText }], rightEvidence: [{ text: secondText }],
    });
    saveRelation(v2.jobId, v1.jobId, {
      rightFileName: v1.fileName, leftEvidence: [{ text: secondText }], rightEvidence: [{ text: firstText }],
    });
    for (const job of [v1, v2]) {
      expect(getHandler(KnowledgeAuditIpc.Get)({}, job.jobId).relations).toMatchObject([{
        jobId: v2.jobId, rightJobId: v1.jobId,
        leftFileName: v2.fileName, rightFileName: v1.fileName,
        leftEvidence: [{ text: secondText }], rightEvidence: [{ text: firstText }],
      }]);
    }
  });

  test('left-side file names fall back to the owning job when its file id is not a job id', () => {
    const left = createJob({ fileName: 'left.md' });
    const right = createJob({ fileName: 'right.md' });
    saveRelation(left.jobId, right.jobId, { leftFileId: 'document-id' });
    expect(getHandler(KnowledgeAuditIpc.Get)({}, right.jobId).relations).toMatchObject([
      { leftFileName: 'left.md' },
    ]);
  });

  test('list and get isolate owners and never expose a foreign left-side file name', () => {
    const foreignJob = createJob({ ownerScope: 'other-owner', fileName: 'private.md' });
    const ownJob = createJob();
    saveRelation(foreignJob.jobId, ownJob.jobId);
    expect(getHandler(KnowledgeAuditIpc.Get)({}, foreignJob.jobId)).toBeNull();
    expect(getHandler(KnowledgeAuditIpc.Get)({}, ownJob.jobId).relations).toMatchObject([
      { leftFileName: '' },
    ]);
    expect(getHandler(KnowledgeAuditIpc.List)({}, {})).toEqual([
      expect.objectContaining({ jobId: ownJob.jobId }),
    ]);
  });

  test.each([
    [KnowledgeRelationType.Contradicts, 0.9, true],
    [KnowledgeRelationType.Supersedes, 0.9, true],
    [KnowledgeRelationType.Duplicate, 1, true],
    [KnowledgeRelationType.Uncertain, 0.65, true],
    [KnowledgeRelationType.Uncertain, 0.64, false],
    [KnowledgeRelationType.Supports, 0.9, false],
  ])('list and get agree on blocking status for %s at %s', (relationType, confidence, blocking) => {
    const left = createJob({ fileName: 'left.md' });
    const right = createJob({ fileName: 'right.md' });
    const unrelated = createJob({ batchId: 'other-batch' });
    saveRelation(left.jobId, right.jobId, { relationType, confidence });
    const list = getHandler(KnowledgeAuditIpc.List);
    expect(list({}, {})).toEqual(expect.arrayContaining([
      expect.objectContaining({ jobId: left.jobId, hasUnresolvedBlocking: blocking }),
      expect.objectContaining({ jobId: right.jobId, hasUnresolvedBlocking: blocking }),
      expect.objectContaining({ jobId: unrelated.jobId, hasUnresolvedBlocking: false }),
    ]));
    for (const job of [left, right]) {
      expect(getHandler(KnowledgeAuditIpc.Get)({}, job.jobId).hasUnresolvedBlocking).toBe(blocking);
    }
    store.resolveRelation('relation', KnowledgeDecisionAction.KeepBoth);
    expect(list({}, { batchId: 'batch' })).toEqual([
      expect.objectContaining({ hasUnresolvedBlocking: false }),
      expect.objectContaining({ hasUnresolvedBlocking: false }),
    ]);
  });

  test('list and get expose the local document id without exposing private job data', () => {
    const job = { ...createJob(), localDocumentId: 'local-document' };
    vi.spyOn(store, 'getJob').mockReturnValue(job);
    vi.spyOn(store, 'listJobs').mockReturnValue([job]);
    for (const view of [getHandler(KnowledgeAuditIpc.Get)({}, job.jobId), ...getHandler(KnowledgeAuditIpc.List)({}, {})]) {
      expect(view).toMatchObject({ jobId: job.jobId, localDocumentId: 'local-document' });
      expect(view).not.toHaveProperty('filePath');
      expect(view).not.toHaveProperty('ownerScope');
    }
  });

  test('AddToLocal delegates to local ingestion and never invokes uploadSelected', async () => {
    const request = { batchId: 'batch', fileIds: ['job-one', 'job-two'] };
    const result = { batchId: request.batchId, results: request.fileIds.map((fileId) => ({ fileId, ok: true })) };
    const addToLocal = vi.fn().mockResolvedValue(result);
    const uploadSelected = vi.fn();
    const coordinator = { addToLocal, uploadSelected } as unknown as KnowledgeAuditCoordinator;
    handle.mockClear();
    registerKnowledgeAuditHandlers({
      getCoordinator: () => coordinator, getAuditStore: () => store, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
    });
    await expect(getHandler(KnowledgeAuditIpc.AddToLocal)({}, request)).resolves.toEqual(result);
    expect(addToLocal).toHaveBeenCalledExactlyOnceWith(request);
    expect(uploadSelected).not.toHaveBeenCalled();
  });

  test('AddToLocal returns a per-file failure when the coordinator is unavailable', async () => {
    const request = { batchId: 'batch', fileIds: ['job-one', 'job-two'] };
    await expect(getHandler(KnowledgeAuditIpc.AddToLocal)({}, request)).resolves.toEqual({
      batchId: request.batchId,
      results: request.fileIds.map((fileId) => ({
        fileId, ok: false, errorCode: KnowledgeAuditErrorCode.NotReadyForUpload,
        errorMessage: 'Coordinator not ready',
      })),
    });
  });

  test('listing marks uploaded jobs stale when the source drifted past the uploaded hash', () => {
    const job = createJob();
    store.updateJob(job.jobId, { status: KnowledgeAuditStatus.Uploaded, fileHash: 'hash-v1' });
    store.markAdmitted(job.jobId, 'doc-1');
    store.markUploaded(job.jobId, 'cloud-1');
    // 事实缓存行：内容已是 v2，但云端还是 v1 → 不同步。
    // 知识库不存副本：事实行与任务共用同一条源路径。
    store.saveLocalDocument({
      fileId: 'row-1',
      ownerScope: 'owner',
      filePath: job.filePath,
      fileName: 'test.md',
      fileHash: 'hash-v2',
      knowledge: {
        fileId: 'row-1', summary: 's', keywords: [], entities: [], claims: [],
        extractionMode: 'rules', extractionConfidence: 0.6, extractedAt: 1,
      },
      uploaded: true,
      tianwenDocumentId: 'cloud-1',
      uploadedFileHash: 'hash-v1',
    });

    const jobs = getHandler(KnowledgeAuditIpc.List)({}, {}) as Array<{ stale?: boolean; staleTianwenDocumentId?: string }>;
    expect(jobs.find((j) => 'stale' in j && j.stale)).toBeDefined();
    // 不同步文档必须带上事实行结转的云端旧句柄，文档列表才能把两行配成一条。
    expect(jobs.find((j) => j.stale)?.staleTianwenDocumentId).toBe('cloud-1');
    const detail = getHandler(KnowledgeAuditIpc.Get)({}, job.jobId) as { stale?: boolean; staleTianwenDocumentId?: string };
    expect(detail?.stale).toBe(true);
    expect(detail?.staleTianwenDocumentId).toBe('cloud-1');

    // 覆盖重传完成后（行 hash 追上上传 hash），stale 复原。
    store.markDocumentUploaded('row-1', 'cloud-2', 'hash-v2');
    const fresh = getHandler(KnowledgeAuditIpc.List)({}, {}) as Array<{ stale?: boolean }>;
    expect(fresh.every((j) => !j.stale)).toBe(true);
  });

  test('ReuploadStale delegates to the coordinator and fails per file when it is unavailable', async () => {
    const request = { filePaths: ['/library/a.md'] };
    const response = { results: [{ filePath: '/library/a.md', state: 'uploaded', ok: true }] };
    const reuploadStaleDocuments = vi.fn().mockResolvedValue(response);
    handle.mockClear();
    registerKnowledgeAuditHandlers({
      getCoordinator: () => ({ reuploadStaleDocuments } as unknown as KnowledgeAuditCoordinator),
      getAuditStore: () => store, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
    });
    await expect(getHandler(KnowledgeAuditIpc.ReuploadStale)({}, request)).resolves.toEqual(response);
    expect(reuploadStaleDocuments).toHaveBeenCalledExactlyOnceWith(request);

    handle.mockClear();
    registerKnowledgeAuditHandlers({
      getCoordinator: () => null, getAuditStore: () => store, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
    });
    await expect(getHandler(KnowledgeAuditIpc.ReuploadStale)({}, request)).resolves.toEqual({
      results: request.filePaths.map((filePath) => ({
        filePath, state: 'failed', ok: false, message: 'Coordinator not ready',
      })),
    });
  });

  test('ResetCloudBinding delegates to the coordinator and returns empty when it is unavailable', () => {
    const request = { tianwenDocumentId: 'cloud-1' };
    const response = { affectedJobs: ['job-1'] };
    const resetCloudBinding = vi.fn().mockReturnValue(response);
    handle.mockClear();
    registerKnowledgeAuditHandlers({
      getCoordinator: () => ({ resetCloudBinding } as unknown as KnowledgeAuditCoordinator),
      getAuditStore: () => store, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
    });
    expect(getHandler(KnowledgeAuditIpc.ResetCloudBinding)({}, request)).toEqual(response);
    expect(resetCloudBinding).toHaveBeenCalledExactlyOnceWith(request);

    handle.mockClear();
    registerKnowledgeAuditHandlers({
      getCoordinator: () => null, getAuditStore: () => store, getOwnerScope: () => 'owner', getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
    });
    expect(getHandler(KnowledgeAuditIpc.ResetCloudBinding)({}, request)).toEqual({ affectedJobs: [] });
  });
});
