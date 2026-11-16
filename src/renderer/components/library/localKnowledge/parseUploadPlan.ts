/**
 * 「解析」按钮：知识库里的文档进来之前已经做过冲突检查，解析就是把检查放行的那份上传天问。
 * 这里把要解析的文档对到冲突检查的任务上（优先本地文档 ID，旧任务才按文件名对），分成五组：
 * - uploads：有放行的任务，按批次勾选后上传；
 * - toAudit：没有任务（冲突检查接入前就在知识库里的文档），照旧先送冲突检查；
 * - reupload：已上传但本地内容更新过（不同步），走覆盖重传 = 删天问旧版 + 传新；
 * - orphans：任务声称已上传、绑定的云文档却不在当前云端列表里（外部删除/换库留下的幽灵绑定），
 *   先重置绑定让任务回可放行态，再按 uploads 走 —— 否则四个桶都不收，点解析静默无反应；
 * - waiting：任务还在检查或等用户处理冲突，这次不动。
 */
import type { LocalKbDocument } from '../../../../shared/docClassify/constants';
import { type KnowledgeAuditJobView, KnowledgeAuditStatus } from '../../../../shared/knowledgeAudit/constants';
import { getAuditForLocalDocument } from './knowledgeDocMerge';

export interface ParseUploadPlan {
  /** batchId → 这一批里要上传的任务 id。 */
  uploads: Map<string, string[]>;
  uploadCount: number;
  toAudit: LocalKbDocument[];
  /** 已上传文档内容更新后的覆盖重传（走 reuploadStale，不占用普通上传集合）。 */
  reupload: LocalKbDocument[];
  /** 幽灵绑定：任务声称已上传但云端配不上，需先 resetCloudBinding 再重新计划。 */
  orphans: Array<{ doc: LocalKbDocument; tianwenDocumentId: string }>;
  waiting: LocalKbDocument[];
}

export interface ParseUploadPlanOptions {
  /**
   * 当前云端列表里可见的云文档 id 集合。云端列表未加载成功时传 undefined ——
   * 加载失败/未加载会把所有绑定误判成孤儿，宁可放弃自愈走原有行为。
   */
  visibleCloudDocIds?: ReadonlySet<string>;
}

const isUploadable = (job: KnowledgeAuditJobView): boolean =>
  job.status === KnowledgeAuditStatus.ReadyForSelection && !job.uploaded && !job.hasUnresolvedBlocking;

export function planParseUploads(
  docs: LocalKbDocument[],
  jobs: KnowledgeAuditJobView[],
  options?: ParseUploadPlanOptions,
): ParseUploadPlan {
  const plan: ParseUploadPlan = {
    uploads: new Map(), uploadCount: 0, toAudit: [], reupload: [], orphans: [], waiting: [],
  };
  for (const doc of docs) {
    const job = getAuditForLocalDocument(doc, jobs);
    if (!job) {
      plan.toAudit.push(doc);
    } else if (job.stale) {
      // 不同步优先于一切：云端落后于本地（含外部上传收编的句柄）→ 覆盖重传。
      // 不要求 job.uploaded —— 绑定可能收编自外部途径，本地任务行从未上传过。
      plan.reupload.push(doc);
    } else if (isUploadable(job)) {
      const ids = plan.uploads.get(job.batchId) ?? [];
      if (!ids.includes(job.jobId)) {
        ids.push(job.jobId);
        plan.uploadCount += 1;
      }
      plan.uploads.set(job.batchId, ids);
    } else if (
      options?.visibleCloudDocIds
      && job.uploaded
      && job.tianwenDocumentId
      && !options.visibleCloudDocIds.has(job.tianwenDocumentId)
    ) {
      // 任务声称已上传、绑定的云文档却不在列表里（发版邮件现场：云文档被外部删除后
      // 无任何 UI 出口能清绑定 —— 条目配不上云文档显示未解析，解析却又四个桶都不收）。
      plan.orphans.push({ doc, tianwenDocumentId: job.tianwenDocumentId });
    } else if (!job.uploaded) {
      plan.waiting.push(doc);
    }
  }
  return plan;
}
