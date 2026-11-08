/** Bridges audit approval to durable local documents. Admission never uploads to Tianwen. */
import { createHash } from 'crypto';
import fs from 'fs';

import { LocalKbDocOrigin } from '../../../shared/docClassify/constants';
import {
  isBlockingRelation,
  isKnowledgeAuditInboxJob,
  type KnowledgeAuditChangedEvent,
  KnowledgeAuditErrorCode,
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
  type KnowledgeUploadBatchResult,
  type KnowledgeUploadResultItem,
} from '../../../shared/knowledgeAudit/constants';
import type { LocalKbService } from '../docClassify/localKbService';
import { isSupportedKnowledgeAuditFile } from './localDocumentParser';
import type { KnowledgeAuditJobRow, KnowledgeAuditStore } from './localKnowledgeStore';

export interface LocalKnowledgeAdmissionDeps {
  store: KnowledgeAuditStore;
  getOwnerScope: () => string;
  localKnowledge?: Pick<LocalKbService, 'addFiles' | 'getState'>;
  notifyChanged: (event: KnowledgeAuditChangedEvent) => void;
}

const MissingSourceErrorCode = {
  NotFound: 'ENOENT',
  NotDirectory: 'ENOTDIR',
} as const;

/** Permission and transient I/O errors are not evidence that the user deleted a file. */
function isMissingSource(filePath: string): boolean {
  try {
    fs.statSync(filePath);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === MissingSourceErrorCode.NotFound || code === MissingSourceErrorCode.NotDirectory;
  }
}

export class LocalKnowledgeAdmission {
  constructor(private readonly deps: LocalKnowledgeAdmissionDeps) {}

  /** Remove unavailable inbox sources in one pass before releasing their surviving peers. */
  pruneMissingJobs(batchId?: string): Set<string> {
    const { store } = this.deps;
    const ownerScope = this.deps.getOwnerScope();
    const removed: KnowledgeAuditJobRow[] = [];
    for (const job of store.listJobs({ ownerScope, batchId })) {
      if (!isKnowledgeAuditInboxJob(job) || job.status === KnowledgeAuditStatus.Uploading
        || job.status === KnowledgeAuditStatus.Uploaded || job.status === KnowledgeAuditStatus.PartiallyUploaded) continue;
      if (isMissingSource(job.localFilePath ?? job.filePath) && store.deleteJob(job.jobId, ownerScope)) {
        removed.push(job);
      }
    }
    if (removed.length > 0) {
      this.releaseUnblockedJobs(false);
      // One invalidation for the whole sweep: subscribers reload the complete inbox.
      this.notify();
    }
    return new Set(removed.map((job) => job.jobId));
  }

  /** Admit complete checks once every conflict has an explicit keep/exclude decision. */
  admitCleanJobs(batchId?: string): void {
    this.pruneMissingJobs(batchId);
    if (!this.deps.localKnowledge) return;
    const ownerScope = this.deps.getOwnerScope();
    const jobs = this.deps.store.listJobs({ ownerScope, batchId });
    for (const job of jobs) {
      if (job.localDocumentId || job.uploaded || job.detectionTruncated || job.localConfirmationRequired
        || job.status !== KnowledgeAuditStatus.ReadyForSelection) continue;
      const hasReview = this.deps.store.listRelations({ ownerScope }).some((rel) => (
        (rel.jobId === job.jobId || rel.leftFileId === job.jobId || rel.rightFileId === job.jobId)
        && isBlockingRelation(rel.relationType, rel.confidence)
        && (!rel.resolved || !rel.keepChoice)
      ));
      if (!hasReview) {
        const result = this.admit(job, false);
        if (!result.ok && this.deps.store.getJob(job.jobId)) {
          this.deps.store.updateJob(job.jobId, { errorCode: result.errorCode, errorMessage: result.errorMessage });
          this.notify(job);
        }
      }
    }
  }

  /** Deleting a conflicting peer also deletes its relations; do not strand surviving jobs in review. */
  reconcileAfterDeletion(): void {
    this.releaseUnblockedJobs();
    this.admitCleanJobs();
  }

  private releaseUnblockedJobs(notify = true): void {
    const { store } = this.deps;
    const ownerScope = this.deps.getOwnerScope();
    const relations = store.listRelations({ ownerScope });
    for (const job of store.listJobs({ ownerScope, statuses: [KnowledgeAuditStatus.AwaitingReview, KnowledgeAuditStatus.ReadyForSelection] })) {
      if (job.localDocumentId || job.uploaded) continue;
      const blocked = relations.some((rel) => (
        (rel.jobId === job.jobId || rel.leftFileId === job.jobId || rel.rightFileId === job.jobId)
        && isBlockingRelation(rel.relationType, rel.confidence)
        && (!rel.resolved || !rel.keepChoice)
      ));
      const status = blocked ? KnowledgeAuditStatus.AwaitingReview : KnowledgeAuditStatus.ReadyForSelection;
      if (job.status !== status || job.localConfirmationRequired !== blocked) {
        store.updateJob(job.jobId, { status, localConfirmationRequired: blocked });
        if (notify) this.notify({ ...job, status });
      }
    }
  }

  addSelected(request: { batchId: string; fileIds: string[] }): KnowledgeUploadBatchResult {
    const removed = this.pruneMissingJobs(request.batchId);
    const results = [...new Set(request.fileIds)].map((fileId): KnowledgeUploadResultItem => {
      if (removed.has(fileId)) return { fileId, ok: false, errorCode: KnowledgeAuditErrorCode.FileMissing };
      const job = this.deps.store.getJob(fileId);
      if (!job || job.ownerScope !== this.deps.getOwnerScope() || job.batchId !== request.batchId) {
        return { fileId, ok: false, errorCode: KnowledgeAuditErrorCode.JobNotFound };
      }
      return this.admit(job, true);
    });
    return { batchId: request.batchId, results };
  }

  private admit(job: KnowledgeAuditJobRow, requireSelection: boolean): KnowledgeUploadResultItem {
    const fail = (errorCode: KnowledgeAuditErrorCode, errorMessage?: string): KnowledgeUploadResultItem => (
      { fileId: job.jobId, ok: false, errorCode, errorMessage }
    );
    if (job.status !== KnowledgeAuditStatus.ReadyForSelection || (requireSelection && !job.selected)) {
      return fail(KnowledgeAuditErrorCode.NotReadyForUpload);
    }
    const { store, localKnowledge } = this.deps;
    const blocked = store.listUnresolvedRelations({ ownerScope: job.ownerScope }).some((rel) => (
      (rel.jobId === job.jobId || rel.leftFileId === job.jobId || rel.rightFileId === job.jobId)
      && isBlockingRelation(rel.relationType, rel.confidence)
    ));
    if (blocked) return fail(KnowledgeAuditErrorCode.UnresolvedConflict);
    if (!localKnowledge) return fail(KnowledgeAuditErrorCode.LocalAdmissionFailed);
    const source = job.localFilePath ?? job.filePath;
    if (!isSupportedKnowledgeAuditFile(source)) return fail(KnowledgeAuditErrorCode.UnsupportedFormat);
    if (isMissingSource(source)) {
      this.pruneMissingJobs(job.batchId);
      return fail(KnowledgeAuditErrorCode.FileMissing);
    }
    try {
      // Copying, validation and binding are synchronous: no user action can invalidate this job mid-admission.
      const contents = fs.readFileSync(source);
      if (createHash('sha256').update(contents).digest('hex') !== job.fileHash) {
        return fail(KnowledgeAuditErrorCode.HashChanged);
      }
      if (job.localDocumentId) return { fileId: job.jobId, ok: true };
      const contentHash = createHash('sha1').update(contents).digest('hex');
      const origin = job.sourceType === KnowledgeAuditSourceType.Manual ? LocalKbDocOrigin.User : LocalKbDocOrigin.Agent;
      const result = localKnowledge.addFiles([source], () => origin);
      if (result.failed.length > 0) throw new Error('Failed to copy the checked document into the local knowledge base.');
      if (result.skippedRemovedPaths?.includes(source)) {
        // Respect deletion as a terminal skip, not a failed copy or content deduplication.
        store.updateJob(job.jobId, { status: KnowledgeAuditStatus.Cancelled, errorCode: null, errorMessage: null });
        store.setSelection(job.jobId, false);
        this.notify({ ...job, status: KnowledgeAuditStatus.Cancelled });
        return { fileId: job.jobId, ok: true, skipped: true };
      }
      const copy = localKnowledge.getState().documents.find((doc) => doc.contentHash === contentHash);
      if (!copy || createHash('sha256').update(fs.readFileSync(copy.filePath)).digest('hex') !== job.fileHash) {
        throw new Error('The local knowledge copy does not match the checked document.');
      }
      store.markAdmitted(job.jobId, copy.id, copy.filePath);
      this.notify(job);
      return { fileId: job.jobId, ok: true };
    } catch (error) {
      // Recheck the source, not the destination copy, if it vanished during the read/copy.
      if (isMissingSource(source)) {
        this.pruneMissingJobs(job.batchId);
        return fail(KnowledgeAuditErrorCode.FileMissing);
      }
      console.error('[KnowledgeAudit] Local admission failed:', error);
      const errorMessage = error instanceof Error ? error.message : String(error);
      store.updateJob(job.jobId, { errorCode: KnowledgeAuditErrorCode.LocalAdmissionFailed, errorMessage });
      this.notify(job);
      return fail(KnowledgeAuditErrorCode.LocalAdmissionFailed, errorMessage);
    }
  }

  private notify(job?: KnowledgeAuditJobRow): void {
    try {
      this.deps.notifyChanged(job ? { jobId: job.jobId, batchId: job.batchId, status: job.status } : {});
    } catch (error) {
      console.warn('[KnowledgeAudit] Local admission notification failed:', error);
    }
  }
}
