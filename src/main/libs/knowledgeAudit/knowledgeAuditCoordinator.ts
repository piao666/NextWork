/**
 * 知识审计协调器（开发方案 §14.6）。
 *
 * - 统一接管所有入库入口；
 * - 调度解析、提取、比较、确认和上传（并发 1，MVP 上限）；
 * - 实施上传放行校验（§11.4）；
 * - 只有本模块可以调用 uploadFileToKb。
 *
 * 天问上传通过依赖注入进入，Renderer 无法绕过审计状态直接触发。
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  isBlockingRelation,
  KNOWLEDGE_AUDIT_PARSE_LIMITS,
  KNOWLEDGE_AUDIT_PARSER_VERSION,
  type KnowledgeAuditChangedEvent,
  KnowledgeAuditErrorCode,
  type KnowledgeAuditSourceType,
  type KnowledgeAuditStatus,
  KnowledgeAuditStatus as Status,
  type KnowledgeAuditSubmitBatchResponse,
  type KnowledgeConflictKeepChoice,
  type KnowledgeEvidenceView,
  type KnowledgeUploadBatchResult,
  type KnowledgeUploadResultItem,
  type LocalDocumentKnowledge,
  type LocalKnowledgeClaim,
} from '../../../shared/knowledgeAudit/constants';
import {
  KNOWLEDGE_AUDIT_CANDIDATE_BUDGETS,
  KNOWLEDGE_AUDIT_CONFIDENCE,
  KnowledgeRelationType,
} from '../../../shared/knowledgeAudit/constants';
import { type TianwenConfig, type TianwenUploadResult } from '../../../shared/tianwen/constants';
import type { LocalKbService } from '../docClassify/localKbService';
import type { KnowledgeAuditModelClient, ModelJudgeInput } from './knowledgeAuditModelClient';
import { excludeUnchangedAdmittedFiles } from './knowledgeAuditSubmission';
import { KnowledgeConflictDecision } from './knowledgeConflictDecision';
import type { KnowledgeExtractionModelClient } from './knowledgeExtractionModelClient';
import {
  type KnowledgeExtractor,
  ModelKnowledgeExtractor,
} from './knowledgeExtractor';
import { judgeClaimPair } from './localConflictJudge';
import { isSupportedKnowledgeAuditFile, parseLocalDocument } from './localDocumentParser';
import { LocalKnowledgeAdmission } from './localKnowledgeAdmission';
import { type KnowledgeDocRef, matchCandidateClaimPairs } from './localKnowledgeMatcher';
import type { KnowledgeAuditJobRow, KnowledgeAuditStore } from './localKnowledgeStore';

// ---------------------------------------------------------------------------
// 依赖注入
// ---------------------------------------------------------------------------

/**
 * The coordinator's local-library dependency. Admission needs addFiles/getState; conflict
 * exclusion additionally needs removeDocument so an excluded admitted side can actually
 * leave the library (removal triggers the audit-footprint cleanup via onDocumentRemoved).
 */
export type CoordinatorLocalKnowledge = Pick<
  LocalKbService,
  'addFiles' | 'getState' | 'removeDocument'
>;

export interface KnowledgeAuditCoordinatorDeps {
  /** Optional only for standalone audit clients; the desktop app always supplies its local library. */
  localKnowledge?: CoordinatorLocalKnowledge;
  store: KnowledgeAuditStore;
  getOwnerScope: () => string;
  getTianwenConfig: () => TianwenConfig | undefined;
  /** 天问上传入口 —— 只允许协调器内部调用（§14.6）。 */
  uploadFileToKb: (config: TianwenConfig, filePath: string) => Promise<TianwenUploadResult>;
  /** 主进程 → 渲染进程状态推送。 */
  notifyChanged: (event: KnowledgeAuditChangedEvent) => void;
  /**
   * 模型结构化裁决客户端（§10.4）。null/缺省 = 纯规则模式；
   * 模型不可用/超时/非 JSON 时自动降级保留规则结果（§18）。
   */
  modelClient?: KnowledgeAuditModelClient | null;
  /**
   * 知识提取能力（§5.2/§8）。缺省 = 模型提取器；
   * 外部可注入自定义实现（如纯规则或测试替身），协调器只依赖接口。
   */
  extractor?: KnowledgeExtractor | null;
  /**
   * 模型结构化提取客户端（§5.2/§14.2）。缺省 = 无模型配置，
   * 模型提取器自动降级规则；模型不可用/超时/非 JSON 时同样降级（§18）。
   */
  extractionModelClient?: KnowledgeExtractionModelClient | null;
}

// ---------------------------------------------------------------------------
// 上传放行校验（§11.4 纯逻辑）
// ---------------------------------------------------------------------------

export interface UploadGateCheckInput {
  status: KnowledgeAuditStatus;
  selected: boolean;
  uploaded: boolean;
  fileExists: boolean;
  currentFileHash?: string;
  auditedFileHash: string;
  hasUnresolvedBlocking: boolean;
}

export type UploadGateResult =
  | { ok: true }
  | { ok: false; code: KnowledgeAuditErrorCode; message: string };

/** 上传放行条件（§11.4）。冲突阻断优先于状态提示，便于用户理解为何被拦。 */
export function checkUploadGate(input: UploadGateCheckInput): UploadGateResult {
  if (input.uploaded) {
    return { ok: true };
  }
  if (!input.fileExists) {
    return { ok: false, code: KnowledgeAuditErrorCode.FileMissing, message: '本地文件已不存在' };
  }
  if (input.currentFileHash !== input.auditedFileHash) {
    return {
      ok: false,
      code: KnowledgeAuditErrorCode.HashChanged,
      message: '文件在检测后被修改，需重新检测',
    };
  }
  if (input.hasUnresolvedBlocking) {
    return {
      ok: false,
      code: KnowledgeAuditErrorCode.UnresolvedConflict,
      message: '存在未处理的高置信冲突或版本关系',
    };
  }
  if (input.status !== Status.ReadyForSelection) {
    return {
      ok: false,
      code: KnowledgeAuditErrorCode.NotReadyForUpload,
      message: `任务状态为 ${input.status}，未达到可上传状态`,
    };
  }
  if (!input.selected) {
    return {
      ok: false,
      code: KnowledgeAuditErrorCode.NotReadyForUpload,
      message: '用户未选择上传该文件',
    };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

function sha256OfFile(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', (streamError) => {
      // 读流失败时小文件退回同步读取。
      try {
        resolve(crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex'));
      } catch {
        reject(streamError);
      }
    });
  });
}

const newId = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;

const toEvidenceViews = (claim: LocalKnowledgeClaim): KnowledgeEvidenceView[] =>
  claim.evidence.slice(0, 3).map((ev) => ({
    text: ev.text.slice(0, 300),
    sectionTitle: ev.sectionTitle,
    pageNumber: ev.pageNumber,
    tableName: ev.tableName,
    cellRange: ev.cellRange,
  }));

/** 组装模型裁决输入（§10.4：只发候选事实和证据片段，不发整篇文档）。 */
const toModelJudgeSide = (side: {
  fileName: string;
  claim: LocalKnowledgeClaim;
}): ModelJudgeInput['left'] => ({
  fileName: side.fileName,
  subject: side.claim.subject,
  predicate: side.claim.predicate,
  value: `${side.claim.value ?? ''}${side.claim.unit ?? ''}`,
  scope: side.claim.scope,
  effectiveFrom: side.claim.effectiveFrom,
  effectiveTo: side.claim.effectiveTo,
  evidenceTexts: side.claim.evidence.slice(0, 3).map((ev) => ev.text.slice(0, 300)),
});

// ---------------------------------------------------------------------------
// 协调器
// ---------------------------------------------------------------------------

export class KnowledgeAuditCoordinator {
  private readonly runningBatches = new Set<string>();
  /** 全局执行队列（并发 1，开发方案 §7.4：MVP 限制解析并发 1～2）。 */
  private runChain: Promise<void> = Promise.resolve();
  /** 知识提取能力（依赖注入，缺省规则提取器）。 */
  private readonly extractor: KnowledgeExtractor;

  private readonly admission: LocalKnowledgeAdmission;
  private readonly conflictDecision: KnowledgeConflictDecision;

  constructor(private readonly deps: KnowledgeAuditCoordinatorDeps) {
    // 默认提取器：模型为主（model 模式），模型不可用/超时/非 JSON 时
    // 由 ModelKnowledgeExtractor 自动降级规则（§18），extractionMode 如实标注。
    this.extractor = deps.extractor
      ?? new ModelKnowledgeExtractor({ modelClient: deps.extractionModelClient ?? null });
    this.admission = new LocalKnowledgeAdmission(deps);
    this.conflictDecision = new KnowledgeConflictDecision({
      store: deps.store,
      getOwnerScope: deps.getOwnerScope,
      notifyChanged: deps.notifyChanged,
      admitReady: () => this.admission.admitCleanJobs(),
      removeAdmitted: (localDocumentId) => this.removeAdmittedDocument(localDocumentId),
    });
  }

  resolveConflictChoice(relationId: string, choice: KnowledgeConflictKeepChoice, comment?: string): { success: true } {
    return this.conflictDecision.resolve(relationId, choice, comment);
  }

  async addToLocal(request: { batchId: string; fileIds: string[] }): Promise<KnowledgeUploadBatchResult> {
    return this.admission.addSelected(request);
  }

  reconcileAfterDeletion(): void {
    this.admission.reconcileAfterDeletion();
  }

  /**
   * 文档被用户从本地知识库删除：删除是明确意图信号，联动清掉它入库时留下的
   * 审计足迹（绑定任务、本地事实缓存、它作为左右两侧参与的冲突关系与决策记录），
   * 再释放被它阻断的幸存任务。语义与审计面板的「删除任务」一致（天问文档不受影响）。
   */
  handleLocalDocumentRemoved(localDocumentId: string): void {
    const jobs = this.deps.store.listJobsByLocalDocument(localDocumentId);
    let removed = 0;
    for (const job of jobs) {
      if (!this.deps.store.deleteJob(job.jobId, job.ownerScope)) continue;
      removed += 1;
      this.emit(job.jobId, job.batchId, Status.Cancelled);
    }
    if (removed === 0) return;
    this.admission.reconcileAfterDeletion();
    console.log(
      `[KnowledgeAudit] Local knowledge document removed; deleted ${removed} bound audit job footprint(s)`,
    );
  }

  /**
   * 冲突决策排除了已入库的文档：把它的副本从本地知识库移除（用户已明确表达意图），
   * 再清理审计足迹。成功移除时 onDocumentRemoved 钩子通常已经做过清理，这里兜底再跑一遍，
   * 保证钩子未接线、副本已缺失或移除失败时足迹也不会残留。天问云端文档永不受影响。
   */
  private removeAdmittedDocument(localDocumentId: string): void {
    try {
      this.deps.localKnowledge?.removeDocument(localDocumentId);
    } catch (error) {
      console.error('[KnowledgeAudit] Failed to remove an excluded document from the local knowledge base:', error);
    }
    this.handleLocalDocumentRemoved(localDocumentId);
  }

  pruneMissingJobs(batchId?: string): Set<string> {
    const removed = this.admission.pruneMissingJobs(batchId);
    if (removed.size > 0) this.admission.admitCleanJobs(batchId);
    return removed;
  }

  // —— 提交 ——

  async submitBatch(request: {
    filePaths: string[];
    sourceType: KnowledgeAuditSourceType;
  }): Promise<KnowledgeAuditSubmitBatchResponse> {
    const filePaths = Array.from(new Set(request.filePaths));
    if (filePaths.length === 0) {
      throw new Error('提交的文件列表为空');
    }
    const supportedPaths = filePaths.filter(isSupportedKnowledgeAuditFile);
    const ignoredCount = filePaths.length - supportedPaths.length;
    if (supportedPaths.length > KNOWLEDGE_AUDIT_PARSE_LIMITS.maxBatchFiles) {
      throw new Error(`单批次文件数超过限制 ${KNOWLEDGE_AUDIT_PARSE_LIMITS.maxBatchFiles}`);
    }

    // 隔离键（开发方案 §13.5）：ownerScope + tenantId + knowledgeBaseId。
    const config = this.deps.getTianwenConfig();
    const tenantId = config?.tianwenTenantId !== undefined && config?.tianwenTenantId !== null
      ? String(config.tianwenTenantId)
      : undefined;
    const knowledgeBaseId = config?.kbId;

    const ownerScope = this.deps.getOwnerScope();
    const pendingPaths = await excludeUnchangedAdmittedFiles({
      filePaths: supportedPaths,
      scope: { ownerScope, tenantId, knowledgeBaseId },
      jobs: this.deps.store.listJobs({ ownerScope }),
      documents: this.deps.localKnowledge?.getState().documents ?? [],
      hashFile: sha256OfFile,
    });
    const skippedCount = supportedPaths.length - pendingPaths.length;
    const batchId = pendingPaths.length > 0 ? newId('batch') : '';
    const jobIds: string[] = [];
    for (const filePath of pendingPaths) {
      // 同路径旧任务失效（§11.4：文件重新提交审计 → 旧检测结果作废）：
      // agent 修改文件后重新提交时，面板只留本条最新任务。
      this.deps.store.supersedeJobsByPath(filePath, ownerScope);
      const job = this.deps.store.createJob({
        batchId,
        ownerScope,
        tenantId,
        knowledgeBaseId,
        filePath,
        fileName: filePath.split(/[\\/]/).pop() ?? filePath,
        fileHash: '',
        sourceType: request.sourceType,
      });
      jobIds.push(job.jobId);
    }
    return { batchId, jobIds, skippedCount, ...(ignoredCount > 0 ? { ignoredCount } : {}) };
  }

  // —— 批次执行（状态机 §12.1）——

  runBatch(batchId: string): Promise<void> {
    if (!batchId) return Promise.resolve();
    // 串行化：同一时刻只跑一个批次，避免多批次并发解析阻塞主进程。
    // 单个批次的异常不得毒化共享队列：一起排队的后续批次（例如分析途中又提交的
    // 新文件）仍必须能执行，否则它们会永远停在「分析中」。
    const next = this.runChain.then(() => this.doRunBatch(batchId));
    this.runChain = next.catch((error: unknown) => {
      console.error(`[KnowledgeAudit] batch run failed: ${batchId}`, error);
    });
    return this.runChain;
  }

  private async doRunBatch(batchId: string): Promise<void> {
    if (this.runningBatches.has(batchId)) return;
    this.runningBatches.add(batchId);
    try {
      this.pruneMissingJobs();
      // 重启恢复（§12.2）：awaiting_review / ready_for_selection / 上传中
      // 的任务保留用户既有决策，只重跑未完成阶段。
      const terminalStatuses = new Set<string>([
        Status.AwaitingReview,
        Status.ReadyForSelection,
        Status.Uploading,
        Status.Uploaded,
        Status.PartiallyUploaded,
        Status.Cancelled,
        Status.Failed,
      ]);
      const jobs = this.deps.store
        .listJobs({ ownerScope: this.deps.getOwnerScope(), batchId })
        .filter((job) => !terminalStatuses.has(job.status));
      const parsed = new Map<string, Awaited<ReturnType<typeof parseLocalDocument>>>();
      const knowledgeByJob = new Map<string, LocalDocumentKnowledge>();

      // 阶段 1：hashing + parsing + extracting（并发 1，MVP）。
      for (const job of jobs) {
        await this.runParsingPhases(job, parsed, knowledgeByJob);
      }

      // 阶段 2 前置：收集解析阶段回写的文件哈希（整文件级同内容判定用）。
      const fileHashByJobId = new Map<string, string>();
      for (const job of jobs) {
        const current = this.deps.store.getJob(job.jobId);
        if (current?.fileHash) fileHashByJobId.set(job.jobId, current.fileHash);
      }

      // 阶段 2：批次全部解析完成后再比较（§6.1）。
      await this.runComparisonPhases(batchId, jobs, knowledgeByJob, fileHashByJobId);
      this.admission.admitCleanJobs(batchId);
    } finally {
      this.runningBatches.delete(batchId);
    }
  }

  /** 运行中任务是否已被外部失效/取消（同路径重提交 supersede、用户删除）。 */
  private isJobInvalidated(jobId: string): boolean {
    const current = this.deps.store.getJob(jobId);
    return current === undefined
      || current.status === Status.Failed
      || current.status === Status.Cancelled;
  }

  private async runParsingPhases(
    job: KnowledgeAuditJobRow,
    parsed: Map<string, Awaited<ReturnType<typeof parseLocalDocument>>>,
    knowledgeByJob: Map<string, LocalDocumentKnowledge>,
  ): Promise<void> {
    const store = this.deps.store;
    try {
      if (this.isJobInvalidated(job.jobId)) return;
      store.updateJob(job.jobId, { status: Status.Hashing });
      this.emit(job.jobId, job.batchId, Status.Hashing);

      const fileHash = await sha256OfFile(job.filePath);
      if (this.isJobInvalidated(job.jobId)) return;
      store.updateJob(job.jobId, {
        fileHash,
        fileMtimeMs: fs.existsSync(job.filePath) ? Math.round(fs.statSync(job.filePath).mtimeMs) : undefined,
      });

      // §4 本地去重（快速通道）：仅限同一路径 —— 同路径同内容重检测无事可做，
      // 内容一致事实一致，直接进入待选择（上传时天问自身按 MD5 去重，409 = 成功复用）。
      // 不同路径的同内容不进快速通道：必须走完比较，由「文档重复」关系请用户定夺保留哪份。
      const existing = store.findHistoryDocumentByHash(job.ownerScope, fileHash);
      if (
        existing?.uploaded
        && isSupportedKnowledgeAuditFile(job.filePath)
        && path.resolve(existing.filePath) === path.resolve(job.filePath)
      ) {
        store.updateJob(job.jobId, { status: Status.ReadyForSelection });
        this.emit(job.jobId, job.batchId, Status.ReadyForSelection);
        return;
      }

      // 各阶段推进前检查：运行中该路径被重新提交（supersede）则放弃，
      // 不再用旧批次覆盖新任务的状态。
      if (this.isJobInvalidated(job.jobId)) return;
      store.updateJob(job.jobId, { status: Status.Parsing });
      this.emit(job.jobId, job.batchId, Status.Parsing);

      const result = await parseLocalDocument({
        fileId: job.jobId,
        filePath: job.filePath,
        fileHash,
      });
      if (this.isJobInvalidated(job.jobId)) return;
      if (result.ok === false) {
        store.updateJob(job.jobId, {
          status: Status.Failed,
          errorCode: result.code,
          errorMessage: result.message,
        });
        this.emit(job.jobId, job.batchId, Status.Failed);
        return;
      }
      parsed.set(job.jobId, result);

      if (this.isJobInvalidated(job.jobId)) return;
      store.updateJob(job.jobId, {
        status: Status.Extracting,
        parseCoverage: result.document.parseCoverage,
        parserVersion: KNOWLEDGE_AUDIT_PARSER_VERSION,
      });
      this.emit(job.jobId, job.batchId, Status.Extracting);

      // 提取走能力接口（knowledgeExtractor.ts）：mode 参数供外部选择
      // rules/model/hybrid；当前缺省实现为纯规则提取。
      const knowledge = await this.extractor.extract({ document: result.document });
      if (this.isJobInvalidated(job.jobId)) return;
      knowledgeByJob.set(job.jobId, knowledge);

      // 本地历史事实缓存（§6.2）。
      store.saveLocalDocument({
        fileId: job.jobId,
        ownerScope: job.ownerScope,
        tenantId: job.tenantId,
        knowledgeBaseId: job.knowledgeBaseId,
        filePath: job.filePath,
        fileName: job.fileName,
        fileHash,
        fileMtimeMs: job.fileMtimeMs,
        title: result.document.title,
        knowledge,
      });
    } catch (error) {
      if (this.isJobInvalidated(job.jobId)) return;
      const message = error instanceof Error ? error.message : String(error);
      store.updateJob(job.jobId, {
        status: Status.Failed,
        errorCode: KnowledgeAuditErrorCode.Internal,
        errorMessage: message,
      });
      this.emit(job.jobId, job.batchId, Status.Failed);
    }
  }

  private async runComparisonPhases(
    batchId: string,
    jobs: Array<NonNullable<ReturnType<KnowledgeAuditStore['getJob']>>>,
    knowledgeByJob: Map<string, LocalDocumentKnowledge>,
    fileHashByJobId: Map<string, string>,
  ): Promise<void> {
    const store = this.deps.store;
    const ownerScope = this.deps.getOwnerScope();

    for (const job of jobs) {
      const knowledge = knowledgeByJob.get(job.jobId);
      if (!knowledge) continue; // 解析失败的 job 不参与比较。
      if (this.isJobInvalidated(job.jobId)) continue; // 已被同路径重提交失效。

      store.updateJob(job.jobId, { status: Status.Comparing });
      this.emit(job.jobId, batchId, Status.Comparing);

      // 本批次其他文档 + 本地历史事实缓存（§6.1/§6.2）。
      const batchOthers: KnowledgeDocRef[] = jobs
        .filter((other) => other.jobId !== job.jobId && knowledgeByJob.has(other.jobId) && !this.isJobInvalidated(other.jobId))
        .map((other) => ({
          fileId: other.jobId,
          fileName: other.fileName,
          filePath: other.filePath,
          keywords: knowledgeByJob.get(other.jobId)?.keywords ?? [],
          knowledge: knowledgeByJob.get(other.jobId)!,
          isHistory: false,
          jobId: other.jobId,
          fileHash: fileHashByJobId.get(other.jobId),
        }));

      const historyDocs = store
        .listHistoryDocuments({
          ownerScope,
          tenantId: job.tenantId,
          knowledgeBaseId: job.knowledgeBaseId,
        })
        // 排除自己 + 本批次文档（批次内文档已通过 batchOthers 比较，§6.1）。
        .filter((doc) => doc.fileId !== job.jobId && !jobs.some((j) => j.jobId === doc.fileId))
        .flatMap((doc) => {
          // Missing inbox sources are removed by pruneMissingJobs. An unavailable archived
          // copy must not erase uploaded/admitted facts or mistake a permission error for deletion.
          if (!fs.existsSync(doc.filePath)) return [];
          return [{
            fileId: doc.fileId,
            fileName: doc.fileName,
            filePath: doc.filePath,
            keywords: doc.knowledge.keywords,
            knowledge: doc.knowledge,
            isHistory: true,
            mtimeMs: doc.fileMtimeMs,
            fileHash: doc.fileHash,
          }];
        });

      const leftFileHash = fileHashByJobId.get(job.jobId);
      // —— 文档级合并（同一逻辑文档只算一份）——
      // 同路径 = 同一逻辑文档的旧版本：新内容已在解析阶段替换其缓存，以最新为准，
      // 不与自己的旧版本比较，也不要求用户对“新旧版本”四选一。
      // 同路径/同内容的重复历史行只留一个代表，否则同一文档会被当成 N 份历史文档，
      // 同一主题按副本数膨胀出 N 条相同冲突（同一文档多次加入的教训）。
      const others = [...batchOthers, ...historyDocs];
      const foreignOthers = others.filter(
        (other) => path.resolve(other.filePath) !== path.resolve(job.filePath),
      );
      const seenPaths = new Set<string>();
      const seenHashes = new Set<string>();
      const representatives: KnowledgeDocRef[] = [];
      let duplicatePartner: KnowledgeDocRef | undefined;
      for (const other of foreignOthers) {
        const otherHash = other.fileHash ?? '';
        if (leftFileHash && otherHash === leftFileHash) {
          // 与新文档整文件完全相同（不同路径）：文档重复。一对内容只记第一个
          // 伙伴（优先本批次待处理任务），不再做事实级比较。
          duplicatePartner ??= other;
          continue;
        }
        const otherPath = path.resolve(other.filePath);
        if (seenPaths.has(otherPath) || (otherHash && seenHashes.has(otherHash))) continue;
        seenPaths.add(otherPath);
        if (otherHash) seenHashes.add(otherHash);
        representatives.push(other);
      }

      // 「文档重复」关系：一双文档一条，阻断并请用户选择保留哪份。
      if (
        duplicatePartner
        && !this.isJobInvalidated(job.jobId)
        && (duplicatePartner.isHistory
          ? store.hasHistoryDocument(duplicatePartner.fileId, ownerScope)
          : !this.isJobInvalidated(duplicatePartner.fileId))
      ) {
        store.saveRelation({
          relationId: `rel-dup-${[job.jobId, duplicatePartner.fileId].sort().join('::')}`,
          ownerScope,
          tenantId: job.tenantId,
          knowledgeBaseId: job.knowledgeBaseId,
          batchId,
          jobId: job.jobId,
          leftFileId: job.jobId,
          rightFileId: duplicatePartner.fileId,
          rightIsHistory: duplicatePartner.isHistory,
          rightFileName: duplicatePartner.fileName,
          relationType: KnowledgeRelationType.Duplicate,
          confidence: 1,
          subject: job.fileName,
          predicate: KnowledgeRelationType.Duplicate,
          scopeOverlap: true,
          timeOverlap: 'yes',
          reason: '不同路径下整文件 SHA-256 相同，内容完全一致（文档重复）',
          recommendation: 'request_confirmation',
          leftEvidence: knowledge.claims.length > 0 ? toEvidenceViews(knowledge.claims[0]) : [],
          rightEvidence: duplicatePartner.knowledge.claims.length > 0
            ? toEvidenceViews(duplicatePartner.knowledge.claims[0])
            : [],
        });
      }

      const matchResult = matchCandidateClaimPairs(
        {
          fileId: job.jobId,
          fileName: job.fileName,
          filePath: job.filePath,
          keywords: knowledge.keywords,
          knowledge,
          isHistory: false,
          jobId: job.jobId,
          fileHash: leftFileHash,
        },
        representatives,
      );
      const candidates = matchResult.pairs;
      if (matchResult.truncated) {
        store.updateJob(job.jobId, { detectionTruncated: true });
      }

      let modelJudged = 0;
      for (const pair of candidates) {
        const isPairInvalidated = () => this.isJobInvalidated(job.jobId) || (pair.right.isHistory
          ? !store.hasHistoryDocument(pair.right.fileId, ownerScope)
          : this.isJobInvalidated(pair.right.fileId));
        if (isPairInvalidated()) continue;
        const ruleVerdict = judgeClaimPair(
          {
            claim: pair.left.claim,
            fileName: pair.left.fileName,
            mtimeMs: pair.left.mtimeMs,
            fileHash: pair.left.fileHash,
          },
          {
            claim: pair.right.claim,
            fileName: pair.right.fileName,
            mtimeMs: pair.right.mtimeMs,
            fileHash: pair.right.fileHash,
          },
        );

        let verdict = ruleVerdict;
        // 模型结构化裁决（§10.4）：仅规则拿不准时咨询 ——
        // uncertain，或置信落在 0.65～0.85 的可能冲突区间（§10.5）。
        const needsModel =
          this.deps.modelClient !== null
          && this.deps.modelClient !== undefined
          && modelJudged < KNOWLEDGE_AUDIT_CANDIDATE_BUDGETS.maxModelJudgmentsPerBatch
          && (ruleVerdict.relationType === KnowledgeRelationType.Uncertain
            || (ruleVerdict.confidence
              >= KNOWLEDGE_AUDIT_CONFIDENCE.possibleThreshold
              && ruleVerdict.confidence < KNOWLEDGE_AUDIT_CONFIDENCE.highThreshold));
        if (needsModel && this.deps.modelClient) {
          const modelInput: ModelJudgeInput = {
            left: toModelJudgeSide(pair.left),
            right: toModelJudgeSide(pair.right),
          };
          const modelVerdict = await this.deps.modelClient.judgeRelation(modelInput);
          modelJudged += 1;
          if (modelVerdict) {
            // §8.3 兜底不可绕过：缺双边证据时模型结论不得为 contradicts/supersedes。
            const lacksEvidence = !ruleVerdict.evidenceBothSides;
            const modelAssertsBlocking =
              modelVerdict.relationType === KnowledgeRelationType.Contradicts
              || modelVerdict.relationType === KnowledgeRelationType.Supersedes;
            verdict = {
              ...ruleVerdict,
              relationType: lacksEvidence && modelAssertsBlocking
                ? KnowledgeRelationType.Uncertain
                : modelVerdict.relationType,
              confidence: modelVerdict.confidence,
              scopeOverlap: modelVerdict.scopeOverlap,
              timeOverlap: modelVerdict.timeOverlap,
              reason: modelVerdict.reason,
              recommendation: modelVerdict.recommendation,
            };
          }
          // 模型 null（不可用/超时/非 JSON）→ 保留规则结果（§18 降级）。
        }

        // A list refresh may have deleted either endpoint while the model was judging.
        if (isPairInvalidated()) continue;
        // 确定性 relationId：a-vs-b 与 b-vs-a 合并为同一条关系（upsert 幂等）。
        const relationKey = [pair.left.fileId, pair.right.fileId].sort().join('::');
        store.saveRelation({
          relationId: `rel-${relationKey}-${verdict.subject}-${verdict.predicate}`,
          ownerScope,
          tenantId: job.tenantId,
          knowledgeBaseId: job.knowledgeBaseId,
          batchId,
          jobId: job.jobId,
          leftFileId: pair.left.fileId,
          rightFileId: pair.right.fileId,
          rightIsHistory: pair.right.isHistory,
          rightFileName: pair.right.fileName,
          relationType: verdict.relationType,
          confidence: verdict.confidence,
          subject: verdict.subject,
          predicate: verdict.predicate,
          leftValue: verdict.leftValue,
          rightValue: verdict.rightValue,
          scopeOverlap: verdict.scopeOverlap,
          timeOverlap: verdict.timeOverlap,
          reason: verdict.reason,
          recommendation: verdict.recommendation,
          leftEvidence: toEvidenceViews(pair.left.claim),
          rightEvidence: toEvidenceViews(pair.right.claim),
        });
      }
    }

    // 终态：有未处理阻断 → awaiting_review，否则 ready_for_selection。
    // 冲突组双侧文档都被阻断（镜像关系归属一侧，双侧判断）。
    for (const job of jobs) {
      if (!knowledgeByJob.has(job.jobId)) continue;
      // 重读 job：parseCoverage/detectionTruncated 在解析阶段已回写；
      // 已被外部失效/取消的任务不覆盖终态。
      const current = store.getJob(job.jobId);
      if (!current || current.status === Status.Failed || current.status === Status.Cancelled) continue;
      const unresolved = store.listUnresolvedRelations({ ownerScope, batchId });
      const hasBlocking = unresolved.some(
        (rel) =>
          (rel.jobId === job.jobId
            || rel.leftFileId === job.jobId
            || rel.rightFileId === job.jobId)
          && isBlockingRelation(rel.relationType, rel.confidence),
      );
      const nextStatus = hasBlocking ? Status.AwaitingReview : Status.ReadyForSelection;
      // §7.1：覆盖率过低不得输出“无冲突”结论 → 标记截断，
      // 由 UI 明示“检测范围已截断/结果可能不完整”，用户手动选择即承担风险。
      const lowCoverage = current.parseCoverage !== undefined && current.parseCoverage < 0.5;
      store.updateJob(job.jobId, {
        status: nextStatus,
        ...(lowCoverage || current.detectionTruncated ? { detectionTruncated: true } : {}),
      });
      this.emit(job.jobId, batchId, nextStatus);
    }
  }

  // —— 用户决策 ——

  resolveRelation(
    relationId: string,
    action: 'supersedes_old' | 'keep_both' | 'different_scope' | 'override_warning' | 'excluded',
    comment?: string,
  ): { success: true } {
    const relation = this.deps.store.getRelation(relationId);
    if (!relation) {
      throw new Error(`关系不存在: ${relationId}`);
    }
    this.deps.store.resolveRelation(relationId, action, comment);
    this.deps.store.recordDecision({
      ownerScope: this.deps.getOwnerScope(),
      batchId: relation.batchId,
      jobId: relation.jobId,
      fileId: relation.leftFileId,
      selected: false,
      action,
      comment,
    });

    // 冲突组两侧 job：全部阻断关系处理完后 → ready_for_selection。
    const ownerScope = this.deps.getOwnerScope();
    const involvedJobIds = [relation.jobId, relation.leftFileId];
    if (relation.rightFileId && !relation.rightIsHistory) {
      involvedJobIds.push(relation.rightFileId);
    }
    for (const jobId of Array.from(new Set(involvedJobIds))) {
      const job = this.deps.store.getJob(jobId);
      if (!job || job.status !== Status.AwaitingReview) continue;
      const stillBlocked = this.deps.store
        .listUnresolvedRelations({ ownerScope, batchId: relation.batchId })
        .some(
          (rel) =>
            (rel.jobId === job.jobId || rel.leftFileId === job.jobId || rel.rightFileId === job.jobId)
            && isBlockingRelation(rel.relationType, rel.confidence),
        );
      if (!stillBlocked) {
        this.deps.store.updateJob(job.jobId, { status: Status.ReadyForSelection });
        this.emit(job.jobId, relation.batchId, Status.ReadyForSelection);
      }
    }
    return { success: true };
  }

  setSelection(jobId: string, selected: boolean): void {
    this.deps.store.setSelection(jobId, selected);
    const job = this.deps.store.getJob(jobId);
    if (job) this.emit(jobId, job.batchId, job.status);
  }

  // —— 上传（唯一的 uploadFileToKb 调用点）——

  async uploadSelected(request: {
    batchId: string;
    fileIds: string[];
  }): Promise<KnowledgeUploadBatchResult> {
    const store = this.deps.store;
    const ownerScope = this.deps.getOwnerScope();
    const results: KnowledgeUploadResultItem[] = [];

    const config = this.deps.getTianwenConfig();
    if (!config?.apiKey || !config.kbId) {
      return {
        batchId: request.batchId,
        results: request.fileIds.map((fileId) => ({
          fileId,
          ok: false,
          errorCode: KnowledgeAuditErrorCode.TianwenNotConfigured,
          errorMessage: '天问未连接，上传保持待处理',
        })),
      };
    }

    for (const fileId of request.fileIds) {
      const job = store.getJob(fileId);
      if (!job || job.ownerScope !== ownerScope) {
        results.push({
          fileId,
          ok: false,
          errorCode: KnowledgeAuditErrorCode.JobNotFound,
          errorMessage: '任务不存在',
        });
        continue;
      }

      // Once admitted, parsing always uses the durable local copy, not the original source.
      const uploadPath = job.localFilePath ?? job.filePath;
      if (!isSupportedKnowledgeAuditFile(uploadPath)) {
        results.push({ fileId, ok: false, errorCode: KnowledgeAuditErrorCode.UnsupportedFormat });
        continue;
      }
      // 放行校验（主进程重新读取状态和文件哈希，§15）。
      let fileExists = false;
      let currentFileHash: string | undefined;
      try {
        fileExists = fs.existsSync(uploadPath);
        if (fileExists) {
          currentFileHash = await sha256OfFile(uploadPath);
        }
      } catch {
        fileExists = false;
      }
      const unresolved = store
        .listUnresolvedRelations({ ownerScope, batchId: request.batchId })
        .filter(
          (rel) =>
            (rel.jobId === job.jobId || rel.leftFileId === job.jobId || rel.rightFileId === job.jobId)
            && isBlockingRelation(rel.relationType, rel.confidence),
        );

      const gate = checkUploadGate({
        status: job.status,
        selected: job.selected,
        uploaded: job.uploaded,
        fileExists,
        currentFileHash,
        auditedFileHash: job.fileHash,
        hasUnresolvedBlocking: unresolved.length > 0,
      });

      if (gate.ok === false) {
        results.push({ fileId, ok: false, errorCode: gate.code, errorMessage: gate.message });
        continue;
      }

      store.updateJob(job.jobId, { status: Status.Uploading });
      this.emit(job.jobId, request.batchId, Status.Uploading);

      try {
        const uploadResult = await this.deps.uploadFileToKb(config, uploadPath);
        if (uploadResult.success) {
          store.markUploaded(job.jobId, uploadResult.documentId);
          // 历史缓存同步上传状态（保留已提取事实）。
          store.markDocumentUploaded(job.jobId, uploadResult.documentId);
          this.emit(job.jobId, request.batchId, Status.Uploaded);
          results.push({
            fileId,
            ok: true,
            documentId: uploadResult.documentId,
            reused: uploadResult.duplicate,
          });
        } else {
          store.updateJob(job.jobId, {
            status: Status.ReadyForSelection,
            errorCode: KnowledgeAuditErrorCode.TianwenUploadFailed,
            errorMessage: uploadResult.message,
          });
          this.emit(job.jobId, request.batchId, Status.ReadyForSelection);
          results.push({
            fileId,
            ok: false,
            errorCode: KnowledgeAuditErrorCode.TianwenUploadFailed,
            errorMessage: uploadResult.message,
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        store.updateJob(job.jobId, {
          status: Status.ReadyForSelection,
          errorCode: KnowledgeAuditErrorCode.TianwenUploadFailed,
          errorMessage: message,
        });
        results.push({
          fileId,
          ok: false,
          errorCode: KnowledgeAuditErrorCode.TianwenUploadFailed,
          errorMessage: message,
        });
      }
    }

    return { batchId: request.batchId, results };
  }

  // —— 重启恢复（§12.2）——

  async resumePendingJobs(): Promise<number> {
    this.pruneMissingJobs();
    const jobs = this.deps.store.listResumableJobs(this.deps.getOwnerScope());

    // §12.2 uploading：应用退出时卡在上传中的任务 —— 决策与选中状态已落库，
    // 重置回待选择由用户重触发（天问按 MD5 去重，重复调用幂等）。
    const stuckUploading = jobs.filter((job) => job.status === Status.Uploading);
    for (const job of stuckUploading) {
      this.deps.store.updateJob(job.jobId, { status: Status.ReadyForSelection });
      this.emit(job.jobId, job.batchId, Status.ReadyForSelection);
    }

    const rerunnable = jobs.filter((job) => job.status !== Status.Uploading);
    const batches = new Set(rerunnable.map((job) => job.batchId));
    for (const batchId of batches) {
      await this.runBatch(batchId);
    }
    this.admission.admitCleanJobs();
    return batches.size;
  }

  // —— 推送 ——

  private emit(jobId: string, batchId: string, status: KnowledgeAuditStatus): void {
    try {
      this.deps.notifyChanged({ jobId, batchId, status });
    } catch {
      // 推送失败不影响状态机。
    }
  }
}
