/**
 * Skip unchanged sources before creating audit jobs.
 *
 * A file is unchanged — and therefore needs no re-audit — when a previous audit
 * job for the same path already recorded this exact content hash. Skips are
 * silent: the user's requirement is that an identical path + identical content
 * is theoretically a no-op.
 */
import path from 'path';

import type { LocalKbDocument } from '../../../shared/docClassify/constants';
import { KnowledgeAuditStatus } from '../../../shared/knowledgeAudit/constants';
import { isSupportedKnowledgeAuditFile } from './localDocumentParser';
import type { HistoryScope, KnowledgeAuditJobRow } from './localKnowledgeStore';

interface SubmissionFilterInput {
  filePaths: string[];
  scope: HistoryScope;
  jobs: KnowledgeAuditJobRow[];
  documents: LocalKbDocument[];
  hashFile: (filePath: string) => Promise<string>;
}

/** Terminal-failure jobs never prove the current content was already audited. */
function isUsablePriorJob(job: KnowledgeAuditJobRow): boolean {
  return job.status !== KnowledgeAuditStatus.Failed
    && job.status !== KnowledgeAuditStatus.Cancelled;
}

export async function excludeUnchangedAdmittedFiles(input: SubmissionFilterInput): Promise<string[]> {
  const documents = new Set(input.documents.map((doc) => doc.id));
  const byPath = new Map<string, KnowledgeAuditJobRow[]>();
  for (const job of input.jobs) {
    if (
      !job.fileHash
      || job.ownerScope !== input.scope.ownerScope
      || job.tenantId !== input.scope.tenantId
      || job.knowledgeBaseId !== input.scope.knowledgeBaseId
      || !isUsablePriorJob(job)
    ) continue;
    const key = path.resolve(job.filePath);
    const candidates = byPath.get(key) ?? [];
    candidates.push(job);
    byPath.set(key, candidates);
  }

  const pending: string[] = [];
  for (const filePath of input.filePaths) {
    const candidates = byPath.get(path.resolve(filePath));
    let unchanged = false;
    if (candidates?.length && isSupportedKnowledgeAuditFile(filePath)) {
      try {
        const hash = await input.hashFile(filePath);
        for (const job of candidates) {
          if (job.fileHash !== hash) continue;
          if (!job.localDocumentId) {
            // Pending or awaiting review with this exact content already audited:
            // re-auditing identical content would only duplicate the outcome.
            unchanged = true;
            break;
          }
          // 已入库任务：路径相同、内容哈希相同即视为未变。知识库不存副本，
          // 任务与本地记录共用同一条源路径，不需要再比对第二个文件。
          // 但入库记录已被用户删掉时这条绑定就是死的：必须重走一遍才能重新入库。
          if (!documents.has(job.localDocumentId)) continue;
          unchanged = true;
          break;
        }
      } catch {
        // Normal audit handling reports missing/unreadable sources; never silently skip them.
      }
    }
    if (!unchanged) pending.push(filePath);
  }
  return pending;
}
