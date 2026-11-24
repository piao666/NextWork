/**
 * 本地知识审计 IPC Handler 注册。
 *
 * 渲染进程通过 window.electron.knowledgeAudit.* 调用这些 handler。
 * 注册点在 main.ts 的 registerAllIpcHandlers 调用链中。
 *
 * 安全边界：uploadSelected 在主进程重新读取数据库状态与文件哈希，
 * 不信任 Renderer 传入的“已通过”标记（开发方案 §15）。
 */

import { BrowserWindow, ipcMain } from 'electron';

import {
  isBlockingRelation,
  type KnowledgeAuditChangedEvent,
  KnowledgeAuditErrorCode,
  KnowledgeAuditIpc,
  type KnowledgeAuditResolveRequest,
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
  type KnowledgeAuditSubmitBatchRequest,
  type KnowledgeRelationView,
  type KnowledgeResetCloudBindingRequest,
  type KnowledgeResetCloudBindingResponse,
  type KnowledgeStaleReuploadResultItem,
  KnowledgeStaleReuploadState,
} from '../../../shared/knowledgeAudit/constants';
import type { TianwenConfig } from '../../../shared/tianwen/constants';
import type { KnowledgeAuditCoordinator } from '../../libs/knowledgeAudit/knowledgeAuditCoordinator';
import type { KnowledgeAuditStore } from '../../libs/knowledgeAudit/localKnowledgeStore';

export interface KnowledgeAuditHandlerDeps {
  /** 惰性获取协调器（initApp 完成 store 初始化后才可用）。 */
  getCoordinator: () => KnowledgeAuditCoordinator | null;
  /** 惰性获取审计存储。 */
  getAuditStore: () => KnowledgeAuditStore | null;
  getOwnerScope: () => string;
  /** 读取当前账号的天问配置（「聊天文档自动加入知识库」开关）。 */
  getTianwenConfig: () => TianwenConfig | undefined;
}

function notifyChanged(payload: KnowledgeAuditChangedEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(KnowledgeAuditIpc.Changed, payload);
  }
}

/** 云端内容是否落后于本地：该文档路径的事实缓存行记录着上传时的内容哈希。 */
function isDocumentStale(
  store: KnowledgeAuditStore,
  ownerScope: string,
  job: { uploaded: boolean; filePath: string; tenantId?: string; knowledgeBaseId?: string },
): boolean {
  return getStaleTianwenDocumentId(store, ownerScope, job) !== undefined;
}

/**
 * 不同步文档结转的云端旧版句柄（事实行上的 tianwenDocumentId）。
 * 供文档列表把本地文档与它对应的云端旧行配对成一条，消灭“已解析/未解析两树重复”。
 */
function getStaleTianwenDocumentId(
  store: KnowledgeAuditStore,
  ownerScope: string,
  job: { uploaded: boolean; filePath: string; tenantId?: string; knowledgeBaseId?: string },
): string | undefined {
  if (!job.filePath) return undefined;
  const row = store.findHistoryDocumentByPath(ownerScope, job.filePath, {
    tenantId: job.tenantId,
    knowledgeBaseId: job.knowledgeBaseId,
  });
  return row?.uploaded && row.uploadedFileHash && row.uploadedFileHash !== row.fileHash
    ? row.tianwenDocumentId
    : undefined;
}

export function registerKnowledgeAuditHandlers(deps: KnowledgeAuditHandlerDeps): void {
  const { getCoordinator, getAuditStore, getOwnerScope, getTianwenConfig } = deps;

  /** 「聊天文档自动加入知识库」开关：关闭后不再自动收集聊天附件与 AI 产出文件。 */
  const autoCollectEnabled = (): boolean => getTianwenConfig()?.autoUpload !== false;

  ipcMain.handle(KnowledgeAuditIpc.Submit, async (_event, filePath: string) => {
    const coordinator = getCoordinator();
    if (!coordinator) return { batchId: '', jobIds: [] };
    // 聊天附件（含 agent 落盘文件状态条）的自动收集入口：开关关闭时静默跳过。
    // 手动「添加文档」走 SubmitBatch(Manual)，不受此开关影响。
    if (!autoCollectEnabled()) return { batchId: '', jobIds: [] };
    const result = await coordinator.submitBatch({
      filePaths: [filePath],
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    void coordinator.runBatch(result.batchId);
    return result;
  });

  ipcMain.handle(KnowledgeAuditIpc.SubmitBatch, async (_event, request: KnowledgeAuditSubmitBatchRequest) => {
    const coordinator = getCoordinator();
    if (!coordinator) return { batchId: '', jobIds: [] };
    // agent 生成/修改文件的自动收集入口；手动添加（Manual）不受此开关影响。
    if (request.sourceType !== KnowledgeAuditSourceType.Manual && !autoCollectEnabled()) {
      return { batchId: '', jobIds: [] };
    }
    const result = await coordinator.submitBatch(request, { force: request.force });
    void coordinator.runBatch(result.batchId);
    return result;
  });

  ipcMain.handle(KnowledgeAuditIpc.List, (_event, filter: { batchId?: string }) => {
    const store = getAuditStore();
    if (!store) return [];
    getCoordinator()?.pruneMissingJobs(filter?.batchId);
    const ownerScope = getOwnerScope();
    const jobs = store.listJobs({ ownerScope, batchId: filter?.batchId });
    const blockingRelations = store.listUnresolvedRelations({ ownerScope, batchId: filter?.batchId })
      .filter((rel) => isBlockingRelation(rel.relationType, rel.confidence));
    return jobs.map((job) => ({
      jobId: job.jobId,
      batchId: job.batchId,
      fileName: job.fileName,
      sourceType: job.sourceType,
      status: job.status,
      parseCoverage: job.parseCoverage,
      hasUnresolvedBlocking: blockingRelations.some((rel) => rel.batchId === job.batchId
        && (rel.jobId === job.jobId || rel.leftFileId === job.jobId || rel.rightFileId === job.jobId)),
      localDocumentId: job.localDocumentId,
      selected: job.selected,
      uploaded: job.uploaded,
      tianwenDocumentId: job.tianwenDocumentId,
      stale: isDocumentStale(store, ownerScope, job),
      staleTianwenDocumentId: getStaleTianwenDocumentId(store, ownerScope, job),
      detectionTruncated: job.detectionTruncated,
      errorCode: job.errorCode,
      errorMessage: job.errorMessage,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    }));
  });

  ipcMain.handle(KnowledgeAuditIpc.Get, (_event, jobId: string) => {
    const store = getAuditStore();
    if (!store) return null;
    const job = store.getJob(jobId);
    if (!job || job.ownerScope !== getOwnerScope()) return null;
    const getLeftFileName = (leftFileId: string, owningJobId: string): string => {
      const leftJob = store.getJob(leftFileId) ?? store.getJob(owningJobId);
      return leftJob?.ownerScope === job.ownerScope ? leftJob.fileName : '';
    };
    const relations = store
      .listRelations({ ownerScope: getOwnerScope(), batchId: job.batchId })
      .filter((rel) => rel.jobId === job.jobId || rel.leftFileId === job.jobId || rel.rightFileId === job.jobId)
      .map((rel): KnowledgeRelationView => ({
        relationId: rel.relationId,
        jobId: rel.jobId,
        leftFileName: getLeftFileName(rel.leftFileId, rel.jobId),
        rightJobId: rel.rightIsHistory ? undefined : rel.rightFileId,
        rightFileName: rel.rightFileName ?? '',
        rightIsHistory: rel.rightIsHistory,
        relationType: rel.relationType,
        confidence: rel.confidence,
        subject: rel.subject,
        predicate: rel.predicate,
        leftValue: rel.leftValue,
        rightValue: rel.rightValue,
        scopeOverlap: rel.scopeOverlap,
        timeOverlap: rel.timeOverlap,
        reason: rel.reason,
        recommendation: rel.recommendation,
        leftEvidence: rel.leftEvidence,
        rightEvidence: rel.rightEvidence,
        resolved: rel.resolved,
        resolvedAction: rel.resolvedAction,
        keepChoice: rel.keepChoice,
      }));
    return {
      jobId: job.jobId,
      batchId: job.batchId,
      fileName: job.fileName,
      sourceType: job.sourceType,
      status: job.status,
      parseCoverage: job.parseCoverage,
      hasUnresolvedBlocking: relations.some(
        (rel) => !rel.resolved && isBlockingRelation(rel.relationType, rel.confidence),
      ),
      localDocumentId: job.localDocumentId,
      selected: job.selected,
      uploaded: job.uploaded,
      tianwenDocumentId: job.tianwenDocumentId,
      stale: isDocumentStale(store, getOwnerScope(), job),
      staleTianwenDocumentId: getStaleTianwenDocumentId(store, getOwnerScope(), job),
      detectionTruncated: job.detectionTruncated,
      errorCode: job.errorCode,
      errorMessage: job.errorMessage,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      relations,
    };
  });

  ipcMain.handle(
    KnowledgeAuditIpc.Resolve,
    async (_event, request: KnowledgeAuditResolveRequest) => {
      const coordinator = getCoordinator();
      if (!coordinator) return { success: false, message: 'Coordinator not ready' };
      try {
        if (request.choice !== undefined) {
          return coordinator.resolveConflictChoice(request.relationId, request.choice, request.comment);
        }
        return coordinator.resolveRelation(request.relationId, request.action, request.comment);
      } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
  );

  ipcMain.handle(
    KnowledgeAuditIpc.SelectUploads,
    (_event, request: { batchId: string; selections: Array<{ jobId: string; selected: boolean }> }) => {
      const coordinator = getCoordinator();
      if (!coordinator) return { success: false };
      for (const selection of request.selections ?? []) {
        coordinator.setSelection(selection.jobId, selection.selected);
      }
      return { success: true };
    },
  );

  ipcMain.handle(
    KnowledgeAuditIpc.UploadSelected,
    async (_event, request: { batchId: string; fileIds: string[] }) => {
      const coordinator = getCoordinator();
      if (!coordinator) {
        return {
          batchId: request.batchId,
          results: request.fileIds.map((fileId) => ({
            fileId,
            ok: false,
            errorCode: KnowledgeAuditErrorCode.NotReadyForUpload,
            errorMessage: 'Coordinator not ready',
          })),
        };
      }
      return coordinator.uploadSelected(request);
    },
  );

  // 覆盖重传（上传不动文案与入口，对“不同步”文档的语义 = 删旧 + 传新）。
  ipcMain.handle(
    KnowledgeAuditIpc.ReuploadStale,
    async (_event, request: { filePaths: string[] }): Promise<{ results: KnowledgeStaleReuploadResultItem[] }> => {
      const coordinator = getCoordinator();
      if (!coordinator) {
        return {
          results: request.filePaths.map((filePath) => ({
            filePath,
            state: KnowledgeStaleReuploadState.Failed,
            ok: false,
            message: 'Coordinator not ready',
          })),
        };
      }
      return coordinator.reuploadStaleDocuments(request);
    },
  );

  // 删除解析的本地配套：云端解析删除后按云文档 id 清绑定（检测事实与冲突记录保留）。
  ipcMain.handle(
    KnowledgeAuditIpc.ResetCloudBinding,
    (_event, request: KnowledgeResetCloudBindingRequest): KnowledgeResetCloudBindingResponse => {
      const coordinator = getCoordinator();
      if (!coordinator) return { affectedJobs: [] };
      const response = coordinator.resetCloudBinding(request);
      notifyChanged({});
      return response;
    },
  );

  ipcMain.handle(
    KnowledgeAuditIpc.AddToLocal,
    async (_event, request: { batchId: string; fileIds: string[] }) => {
      const coordinator = getCoordinator();
      if (!coordinator) {
        return {
          batchId: request.batchId,
          results: request.fileIds.map((fileId) => ({
            fileId,
            ok: false,
            errorCode: KnowledgeAuditErrorCode.NotReadyForUpload,
            errorMessage: 'Coordinator not ready',
          })),
        };
      }
      return coordinator.addToLocal(request);
    },
  );

  ipcMain.handle(KnowledgeAuditIpc.Retry, async (_event, jobId: string) => {
    const store = getAuditStore();
    const coordinator = getCoordinator();
    if (!store || !coordinator) {
      return { success: false, message: 'Job not found' };
    }
    const job = store.getJob(jobId);
    if (!job || job.ownerScope !== getOwnerScope()) {
      return { success: false, message: 'Job not found' };
    }
    if (job.localDocumentId || job.uploaded || job.status === KnowledgeAuditStatus.Uploading) {
      return { success: false, message: 'Only pending local admission jobs can be retried' };
    }
    // A retry rechecks the current bytes with a new identity: old keep choices must not
    // authorize edited content, and rejected peers must not be recreated by a batch rerun.
    const result = await coordinator.submitBatch({ filePaths: [job.filePath], sourceType: job.sourceType });
    // Keep old blocking relations until replacement comparison completes, so a peer
    // cannot be admitted in the gap before its new conflicts are known.
    if (result.batchId) await coordinator.runBatch(result.batchId);
    store.deleteJob(jobId, getOwnerScope());
    coordinator.reconcileAfterDeletion();
    notifyChanged({ jobId, batchId: job.batchId, status: KnowledgeAuditStatus.Cancelled });
    return { success: true };
  });

  ipcMain.handle(KnowledgeAuditIpc.Cancel, (_event, jobId: string) => {
    const store = getAuditStore();
    if (!store) {
      return { success: false, message: 'Job not found' };
    }
    const job = store.getJob(jobId);
    if (!job || job.ownerScope !== getOwnerScope()) {
      return { success: false, message: 'Job not found' };
    }
    store.updateJob(jobId, { status: KnowledgeAuditStatus.Cancelled });
    notifyChanged({ jobId, batchId: job.batchId, status: KnowledgeAuditStatus.Cancelled });
    return { success: true };
  });

  ipcMain.handle(KnowledgeAuditIpc.DeleteJob, (_event, jobId: string) => {
    const store = getAuditStore();
    if (!store) return { success: false };
    const ownerScope = getOwnerScope();
    const job = store.getJob(jobId);
    if (!job || job.ownerScope !== ownerScope) return { success: false };
    const removed = store.deleteJob(jobId, ownerScope);
    if (removed) {
      getCoordinator()?.reconcileAfterDeletion();
      notifyChanged({ jobId, batchId: job.batchId, status: KnowledgeAuditStatus.Cancelled });
      console.log('[KnowledgeAudit] Audit job removed from local ingestion:', jobId);
    }
    return { success: removed };
  });
}
