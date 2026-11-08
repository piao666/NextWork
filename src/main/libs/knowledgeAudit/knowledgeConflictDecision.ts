/** Applies conflict choices to pending tasks only; never removes source or local-library files. */
import {
  isBlockingRelation,
  type KnowledgeAuditChangedEvent,
  KnowledgeAuditErrorCode,
  KnowledgeAuditStatus,
  KnowledgeConflictKeepChoice,
  KnowledgeDecisionAction,
} from '../../../shared/knowledgeAudit/constants';
import type { KnowledgeAuditJobRow, KnowledgeAuditStore } from './localKnowledgeStore';

export interface KnowledgeConflictDecisionDeps {
  store: KnowledgeAuditStore;
  getOwnerScope: () => string;
  notifyChanged: (event: KnowledgeAuditChangedEvent) => void;
  admitReady: () => void;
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
      for (const side of sides) {
        const job = store.getJob(side.fileId);
        if (!side.keep && job && canExcludePendingJob(job)) store.deleteJob(job.jobId, ownerScope);
      }
      this.releaseReadyJobs(ownerScope);
      return true;
    });
    if (changed) {
      this.deps.admitReady();
      try {
        this.deps.notifyChanged({});
      } catch (error) {
        console.warn('[KnowledgeAudit] Conflict decision notification failed:', error);
      }
    }
    return { success: true };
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
