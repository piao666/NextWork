/**
 * 文档更新语义（agent 修改已入库文档）：
 *
 * - 已上传文档被 agent 更新 → 本地事实去抖刷新（云端句柄结转）→「不同步」；
 * - 点「解析」= 覆盖重传：上传新内容、删除云端旧文档、行上句柄换新，不同步清除；
 * - 天问 409 复用（新旧内容哈希撞回云端那份）时不删云端；
 * - 本地内容改回云端版本后刷新，不同步自动复原。
 */
import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { KnowledgeAuditSourceType, KnowledgeAuditStatus, type KnowledgeAuditSubmitBatchResponse, KnowledgeStaleReuploadState } from '../../../shared/knowledgeAudit/constants';
import { LocalKbService } from '../docClassify/localKbService';
import { KnowledgeAuditCoordinator } from './knowledgeAuditCoordinator';
import { type HistoryDocumentRow, initializeKnowledgeAuditTables, KnowledgeAuditStore } from './localKnowledgeStore';

const sha256 = (content: string): string => createHash('sha256').update(content).digest('hex');

const isStale = (row: HistoryDocumentRow | undefined): boolean => (
  Boolean(row?.uploaded && row.uploadedFileHash && row.uploadedFileHash !== row.fileHash)
);

describe('document update semantics', () => {
  let db: Database.Database;
  let store: KnowledgeAuditStore;
  let root: string;
  let library: LocalKbService;
  let coordinator: KnowledgeAuditCoordinator;
  const upload = vi.fn();
  const deleteCloud = vi.fn(async () => ({ success: true }));
  const changed = vi.fn();
  const localChanged = vi.fn();

  const write = (name: string, content: string): string => {
    const filePath = path.join(root, name);
    fs.writeFileSync(filePath, content);
    return filePath;
  };

  const run = async (filePaths: string[]): Promise<KnowledgeAuditSubmitBatchResponse> => {
    const batch = await coordinator.submitBatch({ filePaths, sourceType: KnowledgeAuditSourceType.Manual });
    await coordinator.runBatch(batch.batchId);
    return batch;
  };

  /** agent 事件入口：AgentGenerated 提交（agent 更新永不自动改动天问）。 */
  const submitAgent = async (filePaths: string[]): Promise<KnowledgeAuditSubmitBatchResponse> => {
    const batch = await coordinator.submitBatch({ filePaths, sourceType: KnowledgeAuditSourceType.AgentGenerated });
    await coordinator.runBatch(batch.batchId);
    return batch;
  };

  /** 轮询等待去抖后的刷新落库。 */
  const waitFor = async (predicate: () => boolean): Promise<void> => {
    for (let attempt = 0; attempt < 200 && !predicate(); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(predicate()).toBe(true);
  };

  const setup = async (name: string, content: string): Promise<{ source: string; copyPath: string; batch: KnowledgeAuditSubmitBatchResponse }> => {
    const source = write(name, content);
    const batch = await run([source]);
    coordinator.setSelection(batch.jobIds[0], true);
    upload.mockResolvedValueOnce({ success: true, documentId: 'cloud-1' });
    const uploaded = await coordinator.uploadSelected({ batchId: batch.batchId, fileIds: batch.jobIds });
    expect(uploaded.results[0].ok).toBe(true);
    const copyPath = library.getState().documents[0].filePath;
    return { source, copyPath, batch };
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'update-semantics-'));
    db = new Database(':memory:');
    initializeKnowledgeAuditTables(db);
    store = new KnowledgeAuditStore(db);
    library = new LocalKbService({ rootDir: path.join(root, 'kb'), getModelConfig: () => null, onChanged: localChanged });
    coordinator = new KnowledgeAuditCoordinator({
      store,
      localKnowledge: library,
      getOwnerScope: () => 'owner',
      getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb' }),
      uploadFileToKb: upload,
      deleteFileFromKb: deleteCloud,
      notifyChanged: changed,
      factsRefreshDebounceMs: 10,
    });
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    library.dispose();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('agent update refreshes facts and only marks the document stale — cloud untouched until the user acts', async () => {
    const original = '# 指南\n\n接口超时时间为60秒。';
    const updated = '# 指南\n\n接口超时时间为120秒。';
    const { source, copyPath } = await setup('guide.md', original);

    const rowBefore = store.findHistoryDocumentByPath('owner', copyPath);
    expect(rowBefore?.uploaded).toBe(true);
    expect(rowBefore?.tianwenDocumentId).toBe('cloud-1');
    expect(rowBefore?.uploadedFileHash).toBe(sha256(original));
    expect(isStale(rowBefore)).toBe(false);

    // agent 修改来源文件，提交入口自动转为“更新”分支：静默，不建检测任务。
    fs.writeFileSync(source, updated);
    const second = await submitAgent([source]);
    expect(second.batchId).toBe('');
    expect(second.jobIds).toEqual([]);
    expect(second.overwritingCount ?? 0).toBe(0);
    expect(fs.readFileSync(copyPath, 'utf8')).toBe(updated);

    // 去抖后事实刷新：新内容哈希、旧行删除、云端句柄与上传哈希结转 → 不同步。
    await waitFor(() => {
      const row = store.findHistoryDocumentByPath('owner', copyPath);
      return row !== undefined && row.fileHash === sha256(updated) && row.fileId !== rowBefore?.fileId;
    });
    const staleRow = store.findHistoryDocumentByPath('owner', copyPath);
    expect(isStale(staleRow)).toBe(true);
    // agent 更新绝不自动上传/删除云端：保持首传的一次调用。
    expect(upload).toHaveBeenCalledTimes(1);
    expect(deleteCloud).not.toHaveBeenCalled();
  });

  test('manually re-uploading a changed previously-uploaded document overwrites Tianwen automatically', async () => {
    const original = '# 指南\n\n接口超时时间为60秒。';
    const updated = '# 指南\n\n接口超时时间为120秒。';
    const { source, copyPath } = await setup('ovw.md', original);

    // 手动再次上传修改过的文件 → 覆盖重传：不发“未变跳过”，不建检测任务。
    fs.writeFileSync(source, updated);
    const second = await coordinator.submitBatch({
      filePaths: [source], sourceType: KnowledgeAuditSourceType.Manual,
    });
    expect(second.batchId).toBe('');
    expect(second.jobIds).toEqual([]);
    expect(second.skippedCount).toBe(0);
    expect(second.overwritingCount).toBe(1);
    expect(fs.readFileSync(copyPath, 'utf8')).toBe(updated);

    // 覆盖链自动跑完：上传新内容、删除云端旧版、行上句柄换新、不同步清除。
    upload.mockResolvedValueOnce({ success: true, documentId: 'cloud-2' });
    upload.mockClear();
    deleteCloud.mockClear();
    await waitFor(() => upload.mock.calls.length > 0 && deleteCloud.mock.calls.length > 0);
    expect(deleteCloud).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'test' }), 'cloud-1');
    const rowAfter = store.findHistoryDocumentByPath('owner', copyPath);
    expect(rowAfter?.tianwenDocumentId).toBe('cloud-2');
    expect(rowAfter?.uploadedFileHash).toBe(sha256(updated));
    expect(isStale(rowAfter)).toBe(false);
  });

  test('a 409 reuse of the existing cloud copy deletes nothing', async () => {
    const original = '# 规范\n\n接口超时时间为60秒。';
    const { source, copyPath } = await setup('spec.md', original);
    fs.writeFileSync(source, '# 规范\n\n接口超时时间为90秒，并说明原因。');
    await submitAgent([source]);
    await waitFor(() => isStale(store.findHistoryDocumentByPath('owner', copyPath)));

    // 天问按内容判重复用已有文档（409 → documentId 为云端现存 ID）。
    upload.mockResolvedValueOnce({ success: true, duplicate: true, documentId: 'cloud-1' });
    const response = await coordinator.reuploadStaleDocuments({ filePaths: [copyPath] });
    expect(response.results[0]).toMatchObject({ state: KnowledgeStaleReuploadState.Uploaded, ok: true });
    expect(deleteCloud).not.toHaveBeenCalled();
    const row = store.findHistoryDocumentByPath('owner', copyPath);
    expect(row?.tianwenDocumentId).toBe('cloud-1');
    expect(isStale(row)).toBe(false);
  });

  test('reverting the local content back to the uploaded version clears the stale state', async () => {
    const original = '# 指南\n\n接口超时时间为60秒。';
    const { source, copyPath } = await setup('revert.md', original);
    fs.writeFileSync(source, '# 指南\n\n接口超时时间为90秒。');
    await submitAgent([source]);
    await waitFor(() => isStale(store.findHistoryDocumentByPath('owner', copyPath)));

    // 改回与云端一致的内容：刷新后 fileHash 追上 uploadedFileHash，徽标自然消失。
    fs.writeFileSync(source, original);
    await submitAgent([source]);
    await waitFor(() => !isStale(store.findHistoryDocumentByPath('owner', copyPath)));
    const row = store.findHistoryDocumentByPath('owner', copyPath);
    expect(row?.uploadedFileHash).toBe(sha256(original));
    expect(deleteCloud).not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledTimes(1);
  });

  test('resubmitting the same (already refreshed) source stays silent instead of self-duplicating', async () => {
    // 端到端复现：变更 → 更新分支消化；随后重复提交同一文件。
    // 旧实现把重复提交放回常规流程：同路径旧任务记录的是旧内容 → 判重不命中 →
    // 与库内副本路径的朋友行（同内容不同路径）撞成「文档重复」—— 自己跟自己冲突。
    const original = '# 指南\n\n接口超时时间为60秒。';
    const updated = '# 指南\n\n接口超时时间为120秒。';
    const source = write('dup.md', original);
    const first = await run([source]);
    expect(first.jobIds).toHaveLength(1);
    const copyPath = library.getState().documents[0].filePath;
    const docId = library.getState().documents[0].id;

    fs.writeFileSync(source, updated);
    const second = await run([source]);
    expect(second.batchId).toBe('');
    expect(second.skippedCount).toBe(1);
    await waitFor(() => store.findHistoryDocumentByPath('owner', copyPath)?.fileHash === sha256(updated));

    // 重复提交同一内容：静默消化，不建新任务、不产生关系。
    const third = await run([source]);
    expect(third.batchId).toBe('');
    expect(third.jobIds).toEqual([]);
    expect(third.skippedCount).toBe(1);
    expect(store.listRelations({ ownerScope: 'owner' })).toHaveLength(0);

    // 路径上残留的活跃检测任务（旧内容那一轮）一并作废，不再堵冲突面板。
    const zombie = store.createJob({
      batchId: 'zombie', ownerScope: 'owner', filePath: source,
      fileName: 'dup.md', fileHash: 'stale-hash', sourceType: KnowledgeAuditSourceType.Manual,
    });
    store.updateJob(zombie.jobId, { status: KnowledgeAuditStatus.Comparing });
    await run([source]);
    expect(store.getJob(zombie.jobId)?.status).toBe(KnowledgeAuditStatus.Failed);
    expect(store.getJob(zombie.jobId)?.errorCode).toBe('hash_changed');
    // 库内文档身份不变。
    expect(library.getState().documents[0]?.id).toBe(docId);
  });

  test('a library-only document never audited still goes through detection when explicitly submitted', async () => {
    // 手工入库（未经冲突检查）的文档没有检测事实行：显式提交必须走常规补检，
    // 不能被更新分支的“命中已入库来源”静默吞掉。
    const source = write('manual.md', '# 手工\n\n直接入库的文档。');
    library.addFiles([source]);
    expect(store.findHistoryDocumentByPath('owner', library.getState().documents[0].filePath)).toBeUndefined();

    const batch = await run([source]);
    expect(batch.batchId).not.toBe('');
    expect(batch.jobIds).toHaveLength(1);
    expect(store.getJob(batch.jobIds[0])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
  });
});
