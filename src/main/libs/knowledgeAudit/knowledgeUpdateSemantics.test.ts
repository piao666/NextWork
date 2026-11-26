/**
 * 文档更新语义（已入库文档被修改后再次提交）：
 *
 * - 手动「添加文件」与 agent 事件是同一条更新路径：静默覆盖库内副本 + 事实重提取前
 *   **先把新内容哈希即时落到事实行**（徽标立刻出现，不等 30s 去抖），云端一律不动；
 *   事实重提取按“提取落后于内容”信号在去抖后补齐；点「解析」= 覆盖重传
 *   （上传新内容、删除云端旧文档）；
 * - 覆盖重传入口永不被“同路径已检过同内容”的判重堵死：不同步的库内副本一律放行
 *   （修复刷新窗口期点「解析」触发自动重检后，副本路径留下任务把重传入口卡死的线上状态）；
 * - 事实行从没有上传记录（外部途径上传过天问）→ 收编云端旧版：下载算真实哈希
 *   后建立绑定，内容确实领先 → 徽标成立，点「解析」即覆盖；
 * - 天问 409 复用（新旧内容哈希撞回云端那份）时不删云端；
 * - 本地内容改回云端版本后刷新，不同步自动复原。
 */
import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
  type KnowledgeAuditSubmitBatchResponse,
  KnowledgeExtractionMode,
  KnowledgeStaleReuploadState,
} from '../../../shared/knowledgeAudit/constants';
import type {
  TianwenDownloadResult,
  TianwenKbDocument,
  TianwenKbDocumentsResponse,
} from '../../../shared/tianwen/constants';
import type { SqliteStore } from '../../sqliteStore';
import { LocalKbService } from '../docClassify/localKbService';
import { initializeLocalKbTables } from '../docClassify/localKbStore';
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
  /** 天问云端列表：缺省“云端无同名文档”（无收编）。 */
  const listCloud = vi.fn(async (): Promise<TianwenKbDocumentsResponse> => ({
    success: true,
    data: [] as TianwenKbDocument[],
    total: 0,
  }));
  /** 下载云端旧版内容到临时文件（收编算哈希用）。 */
  const downloadCloud = vi.fn(async (): Promise<TianwenDownloadResult> => ({
    success: false,
    message: 'no cloud document expected',
  }));

  const write = (name: string, content: string): string => {
    const filePath = path.join(root, name);
    fs.writeFileSync(filePath, content);
    return filePath;
  };

  /** 手动「添加文件」入口。 */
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

  /** 轮询等待去抖后的刷新/收编落库。 */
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
    initializeLocalKbTables(db);
    store = new KnowledgeAuditStore(db);
    library = new LocalKbService({
      getStore: () => ({ getDatabase: () => db }) as unknown as SqliteStore,
      getModelConfig: () => null,
      onChanged: localChanged,
    });
    coordinator = new KnowledgeAuditCoordinator({
      store,
      localKnowledge: library,
      getOwnerScope: () => 'owner',
      getTianwenConfig: () => ({ apiKey: 'test', kbId: 'kb', autoConflictCheck: true }),
      uploadFileToKb: upload,
      deleteFileFromKb: deleteCloud,
      listKbDocuments: listCloud,
      downloadKbDocument: downloadCloud,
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

  test('deleting the parse only clears the cloud binding: the job returns to selectable and parses again without re-audit', async () => {
    const original = '# 指南\n\n接口超时时间为60秒。';
    const { batch } = await setup('del-parse.md', original);

    // 同一云文档被第二条任务复用（409 收编/覆盖重传后的常态）：一并检验兄弟绑定同时回落。
    const twin = store.createJob({
      batchId: batch.batchId,
      ownerScope: 'owner',
      filePath: '/elsewhere/twin.md',
      fileName: 'twin.md',
      fileHash: 'irrelevant',
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    store.markUploaded(twin.jobId, 'cloud-1');

    changed.mockClear();
    const reset = coordinator.resetCloudBinding({ tianwenDocumentId: 'cloud-1' });
    expect(reset.affectedJobs).toHaveLength(2);

    for (const jobId of [batch.jobIds[0], twin.jobId]) {
      const job = store.getJob(jobId);
      expect(job?.uploaded).toBe(false);
      expect(job?.tianwenDocumentId).toBeUndefined();
      expect(job?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
      expect(job?.selected).toBe(true);
    }
    // 事实行只清云端三件套：检测事实（哈希）保留，不再标“不同步”。
    const row = store.findHistoryDocumentByPath('owner', library.getState().documents[0].filePath);
    expect(row?.uploaded).toBe(false);
    expect(row?.tianwenDocumentId).toBeUndefined();
    expect(row?.uploadedFileHash).toBeUndefined();
    expect(row?.fileHash).toBe(sha256(original));
    expect(isStale(row)).toBe(false);
    // 状态变更广播（渲染层据此刷新任务与云列表）。
    expect(changed).toHaveBeenCalled();

    // 再点「解析」：任务在可放行态、哈希未变，直接上传成功并绑新云文档 —— 不重跑冲突检查。
    upload.mockResolvedValueOnce({ success: true, documentId: 'cloud-9' });
    const uploadedAgain = await coordinator.uploadSelected({ batchId: batch.batchId, fileIds: [batch.jobIds[0]] });
    expect(uploadedAgain.results[0].ok).toBe(true);
    expect(store.getJob(batch.jobIds[0])?.tianwenDocumentId).toBe('cloud-9');
    expect(store.getJob(batch.jobIds[0])?.uploaded).toBe(true);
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
    expect(second.updatedCount).toBe(1);
    expect(second.skippedCount).toBe(0);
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

  test('manually re-submitting a changed uploaded document stays silent until the user parses', async () => {
    const original = '# 指南\n\n接口超时时间为60秒。';
    const updated = '# 指南\n\n接口超时时间为120秒。';
    const { source, copyPath } = await setup('ovw.md', original);

    // 手动「添加文件」再次提交修改过的文件：与 agent 同路径，只更新本地，
    // 不自动上传、不自动删云端；提示是“已更新”而非“内容未变跳过”。
    fs.writeFileSync(source, updated);
    const second = await coordinator.submitBatch({
      filePaths: [source], sourceType: KnowledgeAuditSourceType.Manual,
    });
    expect(second.batchId).toBe('');
    expect(second.jobIds).toEqual([]);
    expect(second.updatedCount).toBe(1);
    expect(second.skippedCount).toBe(0);
    expect(fs.readFileSync(copyPath, 'utf8')).toBe(updated);

    await waitFor(() => isStale(store.findHistoryDocumentByPath('owner', copyPath)));
    expect(upload).toHaveBeenCalledTimes(1); // 只有首传；手动提交不触发云端动作。
    expect(deleteCloud).not.toHaveBeenCalled();

    // 用户点「解析」= 覆盖重传：上传新内容、删云端旧版、句柄换新、不同步清除。
    upload.mockResolvedValueOnce({ success: true, documentId: 'cloud-2' });
    const response = await coordinator.reuploadStaleDocuments({ filePaths: [copyPath] });
    expect(response.results[0]).toMatchObject({ state: KnowledgeStaleReuploadState.Uploaded, ok: true });
    expect(deleteCloud).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'test' }), 'cloud-1');
    const rowAfter = store.findHistoryDocumentByPath('owner', copyPath);
    expect(rowAfter?.tianwenDocumentId).toBe('cloud-2');
    expect(rowAfter?.uploadedFileHash).toBe(sha256(updated));
    expect(isStale(rowAfter)).toBe(false);
  });

  test('an externally uploaded cloud copy gets adopted, then parse overwrites it', async () => {
    // 天问端早就有同名旧版（天问 Web 等途径上传），本地审计库没有上传记录。
    const original = '# 报价\n\nX项目初始报价为1200万元。';
    const updated = '# 报价\n\n经协商，X项目最终成交价为1100万元。';
    const source = write('extdoc.md', original);
    const first = await run([source]); // 检测通过、入库；本地从未执行过上传。
    expect(first.jobIds).toHaveLength(1);
    const copyPath = library.getState().documents[0].filePath;
    expect(store.findHistoryDocumentByPath('owner', copyPath)?.uploaded).toBe(false);

    // 云端现存同名旧版（内容 = original）。
    listCloud.mockResolvedValueOnce({
      success: true,
      data: [{ id: 'cloud-9', file_name: 'extdoc.md' }],
      total: 1,
    });
    downloadCloud.mockResolvedValueOnce({
      success: true,
      filePath: write('cloud-copy.md', original),
    });

    // 用户改完文件再次「添加文件」：本地更新 + 事实刷新，收编在刷新后完成。
    fs.writeFileSync(source, updated);
    const second = await coordinator.submitBatch({
      filePaths: [source], sourceType: KnowledgeAuditSourceType.Manual,
    });
    expect(second.updatedCount).toBe(1);
    await waitFor(() => store.findHistoryDocumentByPath('owner', copyPath)?.tianwenDocumentId === 'cloud-9');

    const adopted = store.findHistoryDocumentByPath('owner', copyPath);
    expect(adopted?.uploaded).toBe(true);
    expect(adopted?.uploadedFileHash).toBe(sha256(original)); // 云端旧版内容的真实哈希。
    expect(isStale(adopted)).toBe(true); // 本地内容领先云端 → 徽标成立。
    // 收编不等于上传：不自动传、不自动删云端旧版。
    expect(upload).not.toHaveBeenCalled();
    expect(deleteCloud).not.toHaveBeenCalled();

    // 点「解析」= 覆盖重传：上传新内容、删除收编到的云端旧版。
    upload.mockResolvedValueOnce({ success: true, documentId: 'cloud-10' });
    const response = await coordinator.reuploadStaleDocuments({ filePaths: [copyPath] });
    expect(response.results[0]).toMatchObject({ state: KnowledgeStaleReuploadState.Uploaded, ok: true });
    expect(deleteCloud).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'test' }), 'cloud-9');
    const rowAfter = store.findHistoryDocumentByPath('owner', copyPath);
    expect(rowAfter?.tianwenDocumentId).toBe('cloud-10');
    expect(isStale(rowAfter)).toBe(false);
  });

  test('re-submitting an unchanged admitted document still adopts a newly found external cloud copy', async () => {
    // 复现用户的存量状态：文档已改过、事实已刷新，但本地一直没上传记录；
    // 云端后来出现同名旧版。此时重复提交同一（未再修改的）文件也要收编，
    // 否则徽标与配对永远不出现。
    const original = '# 报价\n\nX项目初始报价为1200万元。';
    const updated = '# 报价\n\n经协商，X项目最终成交价为1100万元。';
    const source = write('stuck.md', original);
    await run([source]); // 检测通过、入库（从未上传）。
    const copyPath = library.getState().documents[0].filePath;
    fs.writeFileSync(source, updated);
    await submitAgent([source]); // 更新分支：本地刷新（此刻云端仍无同名 → 无收编）。
    await waitFor(() => store.findHistoryDocumentByPath('owner', copyPath)?.fileHash === sha256(updated));

    // 云端现在有了同名旧版（内容 = original）。
    listCloud.mockResolvedValueOnce({
      success: true,
      data: [{ id: 'cloud-9', file_name: 'stuck.md' }],
      total: 1,
    });
    downloadCloud.mockResolvedValueOnce({
      success: true,
      filePath: write('cloud-stuck.md', original),
    });

    // 重复提交同一未变文件：静默消化 + 收编对账。
    const third = await run([source]);
    expect(third.batchId).toBe('');
    expect(third.jobIds).toEqual([]);
    expect(third.skippedCount).toBe(1);
    await waitFor(() => store.findHistoryDocumentByPath('owner', copyPath)?.tianwenDocumentId === 'cloud-9');

    const adopted = store.findHistoryDocumentByPath('owner', copyPath);
    expect(adopted?.uploadedFileHash).toBe(sha256(original));
    expect(isStale(adopted)).toBe(true);
    expect(upload).not.toHaveBeenCalled();
    expect(deleteCloud).not.toHaveBeenCalled();
  });

  test('an agent edit marks the document stale immediately, before the debounced facts refresh', async () => {
    const original = '# 指南\n\n接口超时时间为60秒。';
    const updated = '# 指南\n\n接口超时时间为120秒。';
    const { source, copyPath } = await setup('instant.md', original);
    expect(isStale(store.findHistoryDocumentByPath('owner', copyPath))).toBe(false);

    // agent 改来源文件并提交：新内容哈希即时落到事实行，徽标不等 30s 去抖。
    fs.writeFileSync(source, updated);
    await submitAgent([source]);
    const marked = store.findHistoryDocumentByPath('owner', copyPath);
    expect(marked?.fileHash).toBe(sha256(updated));
    expect(isStale(marked)).toBe(true);
    expect(marked?.tianwenDocumentId).toBe('cloud-1'); // 云端句柄原样保留。
    expect(upload).toHaveBeenCalledTimes(1); // 提交阶段不动云端。
    expect(deleteCloud).not.toHaveBeenCalled();

    // 去抖后事实仍按“提取落后于内容”补齐：行被重提取替换，不同步保持。
    await waitFor(() => store.findHistoryDocumentByPath('owner', copyPath)?.fileId !== marked?.fileId);
    const refreshed = store.findHistoryDocumentByPath('owner', copyPath);
    expect(isStale(refreshed)).toBe(true);
    expect(refreshed?.uploadedFileHash).toBe(sha256(original));
    expect(refreshed?.tianwenDocumentId).toBe('cloud-1');
  });

  test('parsing immediately after an agent edit overwrites the old cloud copy without waiting', async () => {
    const original = '# 指南\n\n接口超时时间为60秒。';
    const updated = '# 指南\n\n接口超时时间为120秒。';
    const { source, copyPath } = await setup('window.md', original);

    // 刷新还在去抖窗口里：徽标已即时出现，此时点「解析」必须直接走覆盖重传，
    // 不能误入“放行哈希不匹配 → 重检”的岔路。
    fs.writeFileSync(source, updated);
    await submitAgent([source]);
    expect(isStale(store.findHistoryDocumentByPath('owner', copyPath))).toBe(true);

    upload.mockResolvedValueOnce({ success: true, documentId: 'cloud-2' });
    const response = await coordinator.reuploadStaleDocuments({ filePaths: [copyPath] });
    expect(response.results[0]).toMatchObject({ state: KnowledgeStaleReuploadState.Uploaded, ok: true });
    expect(deleteCloud).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'test' }), 'cloud-1');
    const rowAfter = store.findHistoryDocumentByPath('owner', copyPath);
    expect(rowAfter?.tianwenDocumentId).toBe('cloud-2');
    expect(isStale(rowAfter)).toBe(false);
  });

  test('a stale copy whose path already has an audited job still re-uploads on parse', async () => {
    // 线上卡死状态复现：旧版窗口期点「解析」→ 自动重检在副本路径留下了
    // “已检过同内容”的放行任务 → 判重把此后的覆盖重传入口永久堵死（一直报
    // “内容已被跳过”）。事实行已标不同步的路径必须放行救人。
    const original = '# 指南\n\n接口超时时间为60秒。';
    const updated = '# 指南\n\n接口超时时间为120秒。';
    const { source, copyPath } = await setup('stuck-parse.md', original);
    fs.writeFileSync(source, updated);
    await submitAgent([source]);
    await waitFor(() => store.findHistoryDocumentByPath('owner', copyPath)?.fileHash === sha256(updated));

    // 模拟那轮岔路重检留下的同路径任务 + 后被收编重建的事实行（不同步态）。
    const doc = library.getState().documents[0];
    const zombie = store.createJob({
      batchId: 'zombie', ownerScope: 'owner', filePath: copyPath, fileName: 'stuck-parse.md',
      fileHash: sha256(updated), sourceType: KnowledgeAuditSourceType.Manual,
    });
    store.updateJob(zombie.jobId, { status: KnowledgeAuditStatus.ReadyForSelection });
    store.markAdmitted(zombie.jobId, doc.id, copyPath);
    store.saveLocalDocument({
      fileId: zombie.jobId, ownerScope: 'owner', filePath: copyPath, fileName: 'stuck-parse.md',
      fileHash: sha256(updated),
      knowledge: {
        fileId: zombie.jobId, summary: '', keywords: [], entities: [], claims: [],
        extractionMode: KnowledgeExtractionMode.Rules, extractionConfidence: 1, extractedAt: 1,
      },
    });
    store.markDocumentUploaded(zombie.jobId, 'cloud-1', sha256(original));
    expect(isStale(store.findHistoryDocumentByPath('owner', copyPath))).toBe(true);

    // 点「解析」：判重不再吞掉提交 → 快速通道放行 → 上传新内容 → 删云端旧版。
    upload.mockResolvedValueOnce({ success: true, documentId: 'cloud-2' });
    const response = await coordinator.reuploadStaleDocuments({ filePaths: [copyPath] });
    expect(response.results[0]).toMatchObject({ state: KnowledgeStaleReuploadState.Uploaded, ok: true });
    expect(deleteCloud).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'test' }), 'cloud-1');
    const rowAfter = store.findHistoryDocumentByPath('owner', copyPath);
    expect(rowAfter?.tianwenDocumentId).toBe('cloud-2');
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
    expect(second.updatedCount).toBe(1);
    expect(second.skippedCount).toBe(0);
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
    // 不能被更新分支的“命中已入库来源”静默吞掉（即使内容有变化）。
    const source = write('manual.md', '# 手工\n\n直接入库的文档。');
    library.addFiles([source]);
    expect(store.findHistoryDocumentByPath('owner', library.getState().documents[0].filePath)).toBeUndefined();

    const batch = await run([source]);
    expect(batch.batchId).not.toBe('');
    expect(batch.jobIds).toHaveLength(1);
    expect(store.getJob(batch.jobIds[0])?.status).toBe(KnowledgeAuditStatus.ReadyForSelection);
  });
});
