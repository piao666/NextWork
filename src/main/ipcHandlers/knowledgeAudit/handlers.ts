/**
 * 本地知识审计 IPC Handler 注册。
 *
 * 渲染进程通过 window.electron.knowledgeAudit.* 调用这些 handler。
 * 注册点在 main.ts 的 registerAllIpcHandlers 调用链中。
 *
 * 安全边界：uploadSelected 在主进程重新读取数据库状态与文件哈希，
 * 不信任 Renderer 传入的“已通过”标记（开发方案 §15）。
 */

import { ipcMain } from 'electron';
import fs from 'fs';

import {
  isBlockingRelation,
  KnowledgeAuditErrorCode,
  KnowledgeAuditIpc,
  type KnowledgeAuditResolveRequest,
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
  type KnowledgeAuditSubmitBatchRequest,
  type KnowledgeRelationView,
} from '../../../shared/knowledgeAudit/constants';
import type { KnowledgeAuditCoordinator } from '../../libs/knowledgeAudit/knowledgeAuditCoordinator';
import type { KnowledgeAuditStore } from '../../libs/knowledgeAudit/localKnowledgeStore';

export interface KnowledgeAuditHandlerDeps {
  /** 惰性获取协调器（initApp 完成 store 初始化后才可用）。 */
  getCoordinator: () => KnowledgeAuditCoordinator | null;
  /** 惰性获取审计存储。 */
  getAuditStore: () => KnowledgeAuditStore | null;
  getOwnerScope: () => string;
}

export function registerKnowledgeAuditHandlers(deps: KnowledgeAuditHandlerDeps): void {
  const { getCoordinator, getAuditStore, getOwnerScope } = deps;

  ipcMain.handle(KnowledgeAuditIpc.Submit, async (_event, filePath: string) => {
    const coordinator = getCoordinator();
    if (!coordinator) return { batchId: '', jobIds: [] };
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
    const result = await coordinator.submitBatch(request);
    void coordinator.runBatch(result.batchId);
    return result;
  });

  ipcMain.handle(KnowledgeAuditIpc.List, (_event, filter: { batchId?: string }) => {
    const store = getAuditStore();
    if (!store) return [];
    const jobs = store.listJobs({ ownerScope: getOwnerScope(), batchId: filter?.batchId });
    return jobs.map((job) => ({
      jobId: job.jobId,
      batchId: job.batchId,
      fileName: job.fileName,
      sourceType: job.sourceType,
      status: job.status,
      parseCoverage: job.parseCoverage,
      selected: job.selected,
      uploaded: job.uploaded,
      tianwenDocumentId: job.tianwenDocumentId,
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
    const relations = store
      .listRelations({ ownerScope: getOwnerScope(), batchId: job.batchId })
      .filter((rel) => rel.jobId === job.jobId || rel.leftFileId === job.jobId || rel.rightFileId === job.jobId)
      .map((rel): KnowledgeRelationView => ({
        relationId: rel.relationId,
        jobId: rel.jobId,
        leftFileName: job.fileName,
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
      selected: job.selected,
      uploaded: job.uploaded,
      tianwenDocumentId: job.tianwenDocumentId,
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
    store.updateJob(jobId, {
      status: KnowledgeAuditStatus.Pending,
      errorCode: undefined,
      errorMessage: undefined,
    });
    void coordinator.runBatch(job.batchId);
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
    return { success: true };
  });

  // —— 本地历史缓存管理（开发方案 §6.2：用户可清理本地旧知识）——

  ipcMain.handle(KnowledgeAuditIpc.ListHistory, () => {
    const store = getAuditStore();
    if (!store) return [];
    // 已删除文件的缓存不再保留：列出前先清掉本地文件已不存在的缓存行。
    const ownerScope = getOwnerScope();
    for (const doc of store.listHistorySummaries(ownerScope)) {
      if (!fs.existsSync(doc.filePath)) {
        store.deleteHistoryDocument(doc.fileId, ownerScope);
        console.log('[KnowledgeAudit] Pruned history cache of deleted file:', doc.fileId);
      }
    }
    return store.listHistorySummaries(ownerScope);
  });

  ipcMain.handle(KnowledgeAuditIpc.DeleteHistoryDocument, (_event, fileId: string) => {
    const store = getAuditStore();
    if (!store) return { success: false };
    const removed = store.deleteHistoryDocument(fileId, getOwnerScope());
    if (removed) {
      console.log('[KnowledgeAudit] Local history cache removed:', fileId);
    }
    return { success: removed };
  });

  ipcMain.handle(KnowledgeAuditIpc.DeleteJob, (_event, jobId: string) => {
    const store = getAuditStore();
    if (!store) return { success: false };
    const removed = store.deleteJob(jobId, getOwnerScope());
    if (removed) {
      console.log('[KnowledgeAudit] Audit job removed from local ingestion:', jobId);
    }
    return { success: removed };
  });
}
