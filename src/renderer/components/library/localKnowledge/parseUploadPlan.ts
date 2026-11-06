/**
 * 「解析」按钮：知识库里的文档进来之前已经做过冲突检查，解析就是把检查放行的那份上传天问。
 * 这里把要解析的文档对到冲突检查的任务上（和列表合并一样按文件名对），分成三组：
 * - uploads：有放行的任务，按批次勾选后上传；
 * - toAudit：没有任务（冲突检查接入前就在知识库里的文档），照旧先送冲突检查；
 * - waiting：任务还在检查或等用户处理冲突，这次不动。
 */
import type { LocalKbDocument } from '../../../../shared/docClassify/constants';
import { type KnowledgeAuditJobView, KnowledgeAuditStatus } from '../../../../shared/knowledgeAudit/constants';
import { normalizeDocName } from './knowledgeDocMerge';

export interface ParseUploadPlan {
  /** batchId → 这一批里要上传的任务 id。 */
  uploads: Map<string, string[]>;
  uploadCount: number;
  toAudit: LocalKbDocument[];
  waiting: LocalKbDocument[];
}

const isUploadable = (job: KnowledgeAuditJobView): boolean =>
  job.status === KnowledgeAuditStatus.ReadyForSelection && !job.uploaded && !job.hasUnresolvedBlocking;

export function planParseUploads(docs: LocalKbDocument[], jobs: KnowledgeAuditJobView[]): ParseUploadPlan {
  // 同名文件可能交过几次检查，只看最新的一次。
  const latestByName = new Map<string, KnowledgeAuditJobView>();
  for (const job of jobs) {
    const key = normalizeDocName(job.fileName);
    const prev = latestByName.get(key);
    if (!prev || job.updatedAt > prev.updatedAt) latestByName.set(key, job);
  }

  const plan: ParseUploadPlan = { uploads: new Map(), uploadCount: 0, toAudit: [], waiting: [] };
  for (const doc of docs) {
    const job = latestByName.get(normalizeDocName(doc.name));
    if (!job) {
      plan.toAudit.push(doc);
    } else if (isUploadable(job)) {
      const ids = plan.uploads.get(job.batchId) ?? [];
      if (!ids.includes(job.jobId)) {
        ids.push(job.jobId);
        plan.uploadCount += 1;
      }
      plan.uploads.set(job.batchId, ids);
    } else if (!job.uploaded) {
      plan.waiting.push(doc);
    }
  }
  return plan;
}
