 /**
  * Applies conflict choices to audit records: excluded pending tasks are deleted, and an
  * excluded already-admitted document leaves the local library (removal callback) with its
  * audit footprint cleaned. Never touches source files on disk or Tianwen documents.
  */
import path from 'path';

import {
  isBlockingRelation,
  type KnowledgeAuditChangedEvent,
  KnowledgeAuditErrorCode,
  KnowledgeAuditStatus,
  KnowledgeConflictKeepChoice,
  KnowledgeDecisionAction,
  KnowledgeRelationType,
} from '../../../shared/knowledgeAudit/constants';
import type { KnowledgeAuditJobRow, KnowledgeAuditStore } from './localKnowledgeStore';

export interface KnowledgeConflictDecisionDeps {
  store: KnowledgeAuditStore;
  getOwnerScope: () => string;
  notifyChanged: (event: KnowledgeAuditChangedEvent) => void;
  admitReady: () => void;
  /**
   * Remove an already-admitted document from the local library. A conflict choice is an
   * explicit user decision, so the excluded admitted side must actually leave. Callback
   * providers handle the audit-footprint cleanup; failing to remove must not block the
   * rest of the decision (cloud documents are never affected).
   */
  removeAdmitted?: (localDocumentId: string) => void;
}

function canExcludePendingJob(job: KnowledgeAuditJobRow): boolean {
  return !job.localDocumentId && !job.uploaded
    && job.status !== KnowledgeAuditStatus.Uploading
    && job.status !== KnowledgeAuditStatus.Uploaded
    && job.status !== KnowledgeAuditStatus.PartiallyUploaded
    && job.status !== KnowledgeAuditStatus.Cancelled;
}

function isPendingReview(job: KnowledgeAuditJobRow): boolean {
  return !job.localDocumentId && !job.uploaded
    && (job.status === KnowledgeAuditStatus.AwaitingReview || job.status === KnowledgeAuditStatus.ReadyForSelection);
}

export class KnowledgeConflictDecision {
  constructor(private readonly deps: KnowledgeConflictDecisionDeps) {}

  resolve(relationId: string, choice: KnowledgeConflictKeepChoice, comment?: string): { success: true } {
    if (!Object.values(KnowledgeConflictKeepChoice).includes(choice)) {
      throw new Error(KnowledgeAuditErrorCode.InvalidDecision);
    }
    const { store } = this.deps;
    const ownerScope = this.deps.getOwnerScope();
    /** Already-admitted documents excluded by this choice; removed after the transaction commits. */
    const excludedAdmitted: string[] = [];
    const changed = store.transaction(() => {
      const relation = store.getRelation(relationId, ownerScope);
      if (!relation) throw new Error(KnowledgeAuditErrorCode.RelationNotFound);
      if (!relation.rightFileId) throw new Error(KnowledgeAuditErrorCode.InvalidDecision);

      // History references may still identify pending jobs from another batch. Authorize by
      // actual ownership, not by direction, batch membership, or the rightIsHistory hint.
      for (const fileId of new Set([relation.jobId, relation.leftFileId, relation.rightFileId])) {
        const job = store.getJob(fileId);
        if (job ? job.ownerScope !== ownerScope : !store.hasHistoryDocument(fileId, ownerScope)) {
          throw new Error(KnowledgeAuditErrorCode.RelationNotFound);
        }
      }
      // A typed choice is final. Legacy resolved rows require explicit confirmation again.
      if (relation.resolved && relation.keepChoice !== undefined) return false;

      const keepLeft = choice === KnowledgeConflictKeepChoice.A || choice === KnowledgeConflictKeepChoice.Both;
      const keepRight = choice === KnowledgeConflictKeepChoice.B || choice === KnowledgeConflictKeepChoice.Both;
      const action = choice === KnowledgeConflictKeepChoice.Both ? KnowledgeDecisionAction.KeepBoth
        : choice === KnowledgeConflictKeepChoice.None ? KnowledgeDecisionAction.Excluded : KnowledgeDecisionAction.Approved;
      store.resolveRelation(relationId, action, comment, choice);
      const sides = [
        { fileId: relation.leftFileId, keep: keepLeft },
        { fileId: relation.rightFileId, keep: keepRight },
      ];
      for (const side of sides) {
        store.recordDecision({
          ownerScope,
          batchId: relation.batchId,
          jobId: side.fileId,
          fileId: side.fileId,
          selected: side.keep,
          action: side.keep ? action : KnowledgeDecisionAction.Excluded,
          relatedFileIds: sides.filter((other) => other.fileId !== side.fileId).map((other) => other.fileId),
          comment,
        });
      }
      // Delete every excluded task before releasing any survivor. Exclusion cannot be
      // undone by another relation's keep choice or by a stale mutable selection flag.
      // Identical-content duplicates are exempt from admitted-side removal: the kept
      // side's admission binds the very same library copy, so removing it would delete
      // the document the user just chose to keep behind its back.
      const isShareableDuplicate = relation.relationType === KnowledgeRelationType.Duplicate;
      for (const side of sides) {
        const job = store.getJob(side.fileId);
        if (!side.keep && job && canExcludePendingJob(job)) store.deleteJob(job.jobId, ownerScope);
        else if (!side.keep && !isShareableDuplicate) {
          // 排除侧可能是刷新后的事实行（file_id 为 kref-*，不是任务 id）：直接任务
          // 绑定找不到时按副本路径回溯，已入库文档照样要按契约离开本地库。
          const localDocumentId = this.admittedDocumentIdFor(side.fileId, ownerScope);
          if (localDocumentId) excludedAdmitted.push(localDocumentId);
        }
      }
      this.releaseReadyJobs(ownerScope);
      return true;
    });
    if (changed) {
      // Excluded admitted copies leave the local library before survivors are released,
      // so their footprint-cleanup relation deletes are already visible to admitReady.
      for (const localDocumentId of new Set(excludedAdmitted)) {
        try {
          this.deps.removeAdmitted?.(localDocumentId);
        } catch (error) {
          console.error('[KnowledgeAudit] Failed to remove an excluded admitted document:', error);
        }
      }
      this.deps.admitReady();
      try {
        this.deps.notifyChanged({});
      } catch (error) {
        console.warn('[KnowledgeAudit] Conflict decision notification failed:', error);
      }
    }
    return { success: true };
  }

  /**
   * 排除侧对应的已入库本地文档 ID：优先用任务上的直接绑定
   * （job.localDocumentId，涵盖已上传任务）；绑定缺失时（事实重提取后行
   * 是 kref-* 身份，冲突侧只是这条事实行）按行上的库内副本路径回溯到
   * 绑定该路径的入库任务。
   */
  private admittedDocumentIdFor(fileId: string, ownerScope: string): string | undefined {
    const store = this.deps.store;
    const bound = store.getJob(fileId)?.localDocumentId;
    if (bound) return bound;
    const row = store.getHistoryDocument(fileId, ownerScope);
    if (!row) return undefined;
    return store
      .listJobs({ ownerScope })
      .find((candidate) => candidate.localDocumentId
        && candidate.localFilePath
        && path.resolve(candidate.localFilePath) === path.resolve(row.filePath))
      ?.localDocumentId;
  }

  private releaseReadyJobs(ownerScope: string): void {
    const { store } = this.deps;
    const relations = store.listRelations({ ownerScope });
    for (const job of store.listJobs({
      ownerScope,
      statuses: [KnowledgeAuditStatus.AwaitingReview, KnowledgeAuditStatus.ReadyForSelection],
    })) {
      if (!isPendingReview(job)) continue;
      const blocked = relations.some((relation) => (
        (relation.jobId === job.jobId || relation.leftFileId === job.jobId || relation.rightFileId === job.jobId)
        && isBlockingRelation(relation.relationType, relation.confidence)
        && (!relation.resolved || relation.keepChoice === undefined)
      ));
      store.updateJob(job.jobId, {
        status: blocked ? KnowledgeAuditStatus.AwaitingReview : KnowledgeAuditStatus.ReadyForSelection,
        localConfirmationRequired: blocked,
      });
    }
  }
}
