/**
 * 知识审计协调器（开发方案 §14.6）。
 *
 * - 统一接管所有入库入口；
 * - 调度解析、提取、比较、确认和上传（批次之间串行，批次内各阶段的模型调用受限并发，上限 4）；
 * - 实施上传放行校验（§11.4）；
 * - 只有本模块可以调用 uploadFileToKb。
 *
 * 天问上传通过依赖注入进入，Renderer 无法绕过审计状态直接触发。
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import type { LocalKbDocument } from '../../../shared/docClassify/constants';
import {
  isBlockingRelation,
  KNOWLEDGE_AUDIT_PARSE_LIMITS,
  KNOWLEDGE_AUDIT_PARSER_VERSION,
  type KnowledgeAuditChangedEvent,
  KnowledgeAuditErrorCode,
  KnowledgeAuditSourceType,
  type KnowledgeAuditStatus,
  KnowledgeAuditStatus as Status,
  type KnowledgeAuditSubmitBatchResponse,
  KnowledgeClaimStatusSignal,
  type KnowledgeConflictKeepChoice,
  type KnowledgeEvidenceView,
  KnowledgeExtractionMode,
  type KnowledgeResetCloudBindingRequest,
  type KnowledgeResetCloudBindingResponse,
  type KnowledgeStaleReuploadResponse,
  type KnowledgeStaleReuploadResultItem,
  KnowledgeStaleReuploadState,
  type KnowledgeUploadBatchResult,
  type KnowledgeUploadResultItem,
  type LocalDocumentKnowledge,
  type LocalKnowledgeClaim,
  normalizeKnowledgeDocName,
} from '../../../shared/knowledgeAudit/constants';
import {
  KNOWLEDGE_AUDIT_CANDIDATE_BUDGETS,
  KNOWLEDGE_AUDIT_CONFIDENCE,
  KNOWLEDGE_AUDIT_MODEL_CONCURRENCY,
  KnowledgeRelationType,
} from '../../../shared/knowledgeAudit/constants';
import {
  type TianwenConfig,
  type TianwenDeleteResult,
  type TianwenDownloadResult,
  type TianwenKbDocument,
  type TianwenKbDocumentsRequest,
  type TianwenKbDocumentsResponse,
  type TianwenUploadResult,
} from '../../../shared/tianwen/constants';
import { type LocalKbService,normalizeSourcePath } from '../docClassify/localKbService';
import {
  documentEffectiveDate,
  hasVersionSignal,
  isClaimDetailVariant,
  sharedClaimCount,
  sharedClaimKeyRatio,
} from './claimSemantics';
import { mapLimit } from './concurrency';
import {
  DOCUMENT_SIMILARITY_THRESHOLD,
  documentSignature,
  similarityOfSignatures,
} from './documentSimilarity';
import type { KnowledgeAuditModelClient, ModelJudgeInput, ModelJudgeVerdict } from './knowledgeAuditModelClient';
import { excludeUnchangedAdmittedFiles } from './knowledgeAuditSubmission';
import { KnowledgeConflictDecision } from './knowledgeConflictDecision';
import type { KnowledgeExtractionModelClient } from './knowledgeExtractionModelClient';
import {
  type KnowledgeExtractor,
  ModelKnowledgeExtractor,
} from './knowledgeExtractor';
import { judgeClaimPair, type JudgeResult } from './localConflictJudge';
import { checkTianwenUploadGate, isSupportedKnowledgeAuditFile } from './localDocumentParser';
import {
  disposeLocalDocumentParserWorker,
  parseLocalDocumentInWorker,
} from './localDocumentParserClient';
import { LocalKnowledgeAdmission } from './localKnowledgeAdmission';
import {
  type CandidateClaimPair,
  type DocumentFamilyKind,
  documentFamilyKind,
  documentTitleFamilyKind,
  type KnowledgeDocRef,
  matchCandidateClaimPairs,
  normalizeDocumentTopic,
  normalizeFileNameForRelation,
  titleQualifierMatchesScope,
  titleQualifierVariant,
} from './localKnowledgeMatcher';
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
  'addFiles' | 'getState' | 'removeDocument' | 'refreshDocumentFromSource'
>;

export interface KnowledgeAuditCoordinatorDeps {
  /** Optional only for standalone audit clients; the desktop app always supplies its local library. */
  localKnowledge?: CoordinatorLocalKnowledge;
  store: KnowledgeAuditStore;
  getOwnerScope: () => string;
  getTianwenConfig: () => TianwenConfig | undefined;
  /** 天问上传入口 —— 只允许协调器内部调用（§14.6）。 */
  uploadFileToKb: (config: TianwenConfig, filePath: string) => Promise<TianwenUploadResult>;
  /**
   * 天问删除入口（DELETE /knowledge/:id，级联清理云端切片与向量）。
   * 可选：覆盖重传时新内容上传成功后删除云端旧版本；
   * 缺省或失败仅告警，不阻塞上传结果（残留旧副本下次仍可覆盖）。
   */
  deleteFileFromKb?: (config: TianwenConfig, documentId: string) => Promise<TianwenDeleteResult>;
  /**
   * 天问文档列表（外部上传收编：按文件名找云端现存的同名旧版）。
   * 可选：未注入时跳过收编，保持“云端有但本地不知道”的旧行为。
   */
  listKbDocuments?: (
    config: TianwenConfig,
    request: TianwenKbDocumentsRequest,
  ) => Promise<TianwenKbDocumentsResponse>;
  /**
   * 天问文档下载（收编时取云端旧版内容算真实哈希：“不同步”由内容对比诚实得出，
   * 云端已是新内容时不误报）。临时文件由收编逻辑用后即删。
   */
  downloadKbDocument?: (
    config: TianwenConfig,
    documentId: string,
    fileName?: string,
  ) => Promise<TianwenDownloadResult>;
  /**
   * 文档更新后事实重提取的去抖窗口（生产默认 30 秒；测试注入小值）。
   * 连续多次编辑同一来源文件，只按最后一次的内容刷新事实。
   */
  factsRefreshDebounceMs?: number;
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

/** 版本演进卡片优先展示「替代/更新」声明所在的原文，其次退回第一条事实。 */
const preferredEvidenceClaim = (claims: LocalKnowledgeClaim[]): LocalKnowledgeClaim | undefined =>
  claims.find((claim) => claim.status === KnowledgeClaimStatusSignal.VersionSignal) ?? claims[0];

/** 解析结果里的标题（解析失败时 undefined）。 */
const parsedTitleOf = (
  parsed: Map<string, Awaited<ReturnType<typeof parseLocalDocumentInWorker>>>,
  jobId: string,
): string | undefined => {
  const result = parsed.get(jobId);
  return result && result.ok ? result.document.title : undefined;
};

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

/** 中间态（尚未进入终态）的任务状态：比较阶段异常时用于兜底放开，避免永久阻断。 */
const ComparisonPhaseBusyStatuses = new Set<string>([
  Status.Pending,
  Status.Hashing,
  Status.Parsing,
  Status.Extracting,
  Status.Extracted,
  Status.Comparing,
]);

/** 提交交给更新分支后的结论：已更新 / 内容未变静默 / 未命中（走常规检测）。 */
const UpdateOutcome = {
  NotAdmitted: 'not-admitted',
  Updated: 'updated',
  Unchanged: 'unchanged',
} as const;
type UpdateOutcome = (typeof UpdateOutcome)[keyof typeof UpdateOutcome];

export class KnowledgeAuditCoordinator {
  private readonly runningBatches = new Set<string>();
  /** 全局执行队列（批次间串行：一次只跑一个批次，批内阶段按上限并发）。 */
  private runChain: Promise<void> = Promise.resolve();
  /** 知识提取能力（依赖注入，缺省规则提取器）。 */
  private readonly extractor: KnowledgeExtractor;

  private readonly admission: LocalKnowledgeAdmission;
  private readonly conflictDecision: KnowledgeConflictDecision;

  /** 文档更新后的事实重提取去抖（30 秒内连续编辑只按最后一次内容刷新）。 */
  private static readonly FACTS_REFRESH_DEBOUNCE_MS = 30_000;
  private readonly factsRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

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

  /**
   * 应用退出时调：关掉常驻的文档解析 worker 子进程，拒绝在途与排队请求。
   * 解析已搬到子进程（P0-4-1），不 dispose 会留下孤儿进程。
   */
  dispose(): void {
    disposeLocalDocumentParserWorker();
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
   *
   * 事实缓存有两类身份：任务 id 键控的原始行（deleteJob 顺带清理）与**刷新后**
   * kref-* 键控的行（deleteJob 清不到）——后者按源文件路径补清，否则文档已删、
   * 事实残留，后续新文档仍会与幽灵事实比对（线上复现：更新过的已上传文档被排除
   * 后本地不消失）。路径从绑定任务回溯。
   */
  handleLocalDocumentRemoved(localDocumentId: string): void {
    const timer = this.factsRefreshTimers.get(localDocumentId);
    if (timer) {
      clearTimeout(timer);
      this.factsRefreshTimers.delete(localDocumentId);
    }
    const store = this.deps.store;
    const ownerScope = this.deps.getOwnerScope();
    const jobs = store.listJobsByLocalDocument(localDocumentId);
    const removedFootprints: string[] = [];
    for (const job of jobs) {
      if (!store.deleteJob(job.jobId, job.ownerScope)) continue;
      removedFootprints.push(job.jobId);
      this.emit(job.jobId, job.batchId, Status.Cancelled);
    }
    // 刷新后的事实行不是任务 id：按源文件路径把残余事实与关系足迹一并清掉。
    const sourcePath = jobs.find((job) => job.localDocumentId)?.filePath;
    const residue = sourcePath ? store.findHistoryDocumentByPath(ownerScope, sourcePath) : undefined;
    if (residue && !jobs.some((job) => job.jobId === residue.fileId)) {
      store.deleteHistoryFootprints([residue.fileId], ownerScope);
      store.deleteHistoryDocument(residue.fileId, ownerScope);
      removedFootprints.push(residue.fileId);
    }
    if (removedFootprints.length === 0) return;
    this.admission.reconcileAfterDeletion();
    console.log(
      `[KnowledgeAudit] Local knowledge document removed; deleted ${removedFootprints.length} audit footprint(s)`,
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
  }, options: { force?: boolean } = {}): Promise<KnowledgeAuditSubmitBatchResponse> {
    const filePaths = Array.from(new Set(request.filePaths)).map(normalizeSourcePath);
    if (filePaths.length === 0) {
      throw new Error('提交的文件列表为空');
    }
    const supportedPaths = filePaths.filter(isSupportedKnowledgeAuditFile);
    // 上传门禁（格式白名单 ∩ 50 MB）**先于** doRunBatch 的冲突检查分支执行：无论
    // 「自动冲突检查」开关开没开，送检前都要过这道闸。关闭时批次走 runMinimalAuditPhases，
    // 不调用 parseLocalDocument，没有这道闸超大文件会一路放行到云端；格式白名单同时把
    // NextWork 本地可解析、天问不接受的 html/htm 挡掉。批大小上限仍按 supportedPaths 计
    // （只对支持格式做 stat，不 stat 不支持的原始路径，保持现有语义）。legacy /
    // resumePendingJobs 的历史任务不经过这里，只在 uploadSelected 再 gate 一次。
    const acceptedPaths: string[] = [];
    let blockedFormatCount = 0;
    let oversizedCount = 0;
    for (const filePath of supportedPaths) {
      const gate = checkTianwenUploadGate(filePath);
      if (gate.ok === false) {
        if (gate.code === KnowledgeAuditErrorCode.FileTooLarge) {
          oversizedCount += 1;
        } else {
          blockedFormatCount += 1;
        }
      } else {
        acceptedPaths.push(filePath);
      }
    }
    // 格式不支持的（含 html/htm）与原本就不支持的一并静默忽略。
    const ignoredCount = filePaths.length - supportedPaths.length + blockedFormatCount;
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
    // 隔离键也用于更新分支的“是否已有事实”判断：跨 kb/租户的提交保持旧语义（各自检测）。
    const updateScope = { ownerScope, tenantId, knowledgeBaseId };
    // 文档更新语义：提交路径命中已入库文档的来源文件时全归更新分支管理 ——
    // 手动「添加文件」与 agent 事件同一条更新路径：静默覆盖副本 + 30s 去抖刷新事实，
    // 云端一律不动（覆盖重传只能由用户在文档列表点「解析」触发）。
    // 新加入的文档不受影响，照常全量检测。
    const submittedPaths: string[] = [];
    let updatedCount = 0;
    for (const filePath of acceptedPaths) {
      // 先走更新分支：让本地记录的内容哈希/大小/时间与源文件保持如实（即使这次要建检测任务）。
      const outcome = await this.applyAdmittedDocumentUpdate(filePath, updateScope);
      if (outcome === UpdateOutcome.Updated) updatedCount += 1;
      // force：用户显式要求"现在就重检这份文件"（覆盖重传 / 放行哈希不匹配后的重新送检）。
      // 不跳过更新之外的两道闸 —— 否则源内容已与事实行一致时会被静默消化成 Unchanged，
      // 重新送检永远发起不了，上传门禁会一直报 HashChanged。
      if (options.force) {
        submittedPaths.push(filePath);
        continue;
      }
      if (outcome === UpdateOutcome.Updated) continue;
      if (outcome === UpdateOutcome.Unchanged) continue;
      submittedPaths.push(filePath);
    }
    const pendingPaths = options.force ? submittedPaths : await excludeUnchangedAdmittedFiles({
      filePaths: submittedPaths,
      scope: { ownerScope, tenantId, knowledgeBaseId },
      jobs: this.deps.store.listJobs({ ownerScope }),
      documents: this.deps.localKnowledge?.getState().documents ?? [],
      hashFile: sha256OfFile,
    });
    // 不同步的文档不适用“内容未变跳过”：点「解析」的覆盖重传必须建任务
    // （快速通道直接放行为待上传，成功后删云端旧版）。此前线上出现过岔路：
    // 用户在刷新窗口期点「解析」→ 放行哈希不匹配 → 自动重检在副本路径留下
    // “已检过同内容”的任务 → 判重把此后的覆盖重传入口永久堵死（一直报
    // “内容已被跳过”）。事实行已标不同步的路径一律放行。
    const reuploadable: string[] = [];
    for (const filePath of submittedPaths) {
      if (pendingPaths.includes(filePath)) continue;
      const row = this.deps.store.findHistoryDocumentByPath(ownerScope, filePath, {
        tenantId,
        knowledgeBaseId,
      });
      if (row?.uploaded && row.uploadedFileHash && row.uploadedFileHash !== row.fileHash) {
        reuploadable.push(filePath);
      }
    }
    const finalPaths = reuploadable.length > 0 ? [...pendingPaths, ...reuploadable] : pendingPaths;
    const batchId = finalPaths.length > 0 ? newId('batch') : '';
    const jobIds: string[] = [];
    for (const rawPath of finalPaths) {
      // 路径口径与本地知识库共用（normalizeSourcePath）：任务的 filePath 就是文档身份，
      // 两边必须逐字节相同，否则入库绑定与事实行会对不上。
      const filePath = normalizeSourcePath(rawPath);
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
    return {
      batchId,
      jobIds,
      // 内容未变的重复提交（更新分支静默消化 + 判重跳过），如实计入“跳过”。
      skippedCount: acceptedPaths.length - updatedCount - finalPaths.length,
      ...(updatedCount > 0 ? { updatedCount } : {}),
      ...(ignoredCount > 0 ? { ignoredCount } : {}),
      ...(oversizedCount > 0 ? { oversizedCount } : {}),
    };
  }

  // —— 已入库文档的更新（文档更新语义）——

  /**
   * 提交路径命中某已入库文档的来源文件时按更新语义处理（手动「添加文件」与
   * agent 事件同一条路径，不区分谁改的文件）：
   *
   * - 当前隔离键下没有该文档的检测事实（手工入库，或跨 owner/租户/kb 提交）→
   *   NotAdmitted 走常规全量检测，保持旧语义；
   * - 内容与库内副本不一致（变更）或副本损坏/缺失 → 覆盖/重建副本（文档身份与
   *   分类不变）→ 旧一轮活跃检测任务失效 → 排定 30s 去抖的事实重提取 → Updated
   *   （提交方如实提示“已更新”，不误报“内容未变”）；
   * - 内容一致的重复提交 → Unchanged 静默消化，路径上残留的活跃检测一并作废；
   *   事实行落后时自愈重排刷新；事实行还没有上传记录时顺带排定“外部上传收编”。
   *
   * 云端永远不动：覆盖重传只能由用户在文档列表点「解析」触发（上传新内容 +
   * 删除云端旧版），任何提交入口都不自动改动天问。
   */
  private async applyAdmittedDocumentUpdate(
    filePath: string,
    scope: { ownerScope: string; tenantId?: string; knowledgeBaseId?: string },
  ): Promise<UpdateOutcome> {
    const localKnowledge = this.deps.localKnowledge;
    if (!localKnowledge) return UpdateOutcome.NotAdmitted;
    const resolved = path.resolve(filePath);
    const doc = localKnowledge.getState().documents.find(
      (candidate) => candidate.filePath && path.resolve(candidate.filePath) === resolved,
    );
    if (!doc) return UpdateOutcome.NotAdmitted;
    const store = this.deps.store;
    const row = store.findHistoryDocumentByPath(scope.ownerScope, doc.filePath, scope);
    if (!row) return UpdateOutcome.NotAdmitted; // 该隔离键下未检测过：显式提交视为补检。
    let updated: LocalKbDocument | null = null;
    if (isSupportedKnowledgeAuditFile(filePath) && fs.existsSync(filePath)) {
      updated = localKnowledge.refreshDocumentFromSource(doc.id, filePath);
    }
    if (updated) {
      // 变更或副本修复：副本已按最新来源内容覆盖；旧任务失效；事实重提取去抖排定。
      store.supersedeJobsByPath(filePath, scope.ownerScope);
      store.supersedeJobsByPath(updated.filePath, scope.ownerScope);
      // 新内容哈希立即落到事实行：徽标即时出现，不等 30s 去抖的事实重提取
      // （否则窗口期内文档短暂显示“未分析”，用户此时点「解析」还会误入
      // “放行哈希不匹配 → 重检”的岔路）。提取的事实仍描述旧内容，由去抖后的
      // refreshDocumentFacts 按“事实落后于内容”信号重提取。
      try {
        const copyHash = await sha256OfFile(updated.filePath);
        if (row.fileHash !== copyHash) {
          store.markDocumentContentChanged(row.fileId, copyHash, updated.mtimeMs);
          this.deps.notifyChanged({});
        }
      } catch (error) {
        console.warn('[KnowledgeAudit] Failed to mark refreshed content hash on the facts row:', error);
      }
      this.scheduleDocumentFactsRefresh(updated);
      console.log(
        `[KnowledgeAudit] Admitted document content updated: ${path.basename(filePath)}`,
      );
      return UpdateOutcome.Updated;
    }
    if (!fs.existsSync(doc.filePath)) return UpdateOutcome.Unchanged; // 副本缺失且来源不可读：不产生新任务。
    if (row.fileHash !== await sha256OfFile(doc.filePath)) {
      // 事实行落后于副本内容：上次刷新仍在排队或曾失败，自愈重排一次刷新。
      this.scheduleDocumentFactsRefresh(doc);
    } else if (!row.uploaded) {
      // 从未通过本地上传：可能存在外部途径上传的云端旧版，排定收编对账。
      this.scheduleExternalBindingAdoption(doc);
    }
    // 同一内容的重复提交：静默消化，路径上残留的活跃检测一并作废。
    store.supersedeJobsByPath(filePath, scope.ownerScope);
    store.supersedeJobsByPath(doc.filePath, scope.ownerScope);
    return UpdateOutcome.Unchanged;
  }

  /** 排定一次“外部上传收编”对账（串入全局执行队列，不与检测批次并发）。 */
  private scheduleExternalBindingAdoption(doc: Pick<LocalKbDocument, 'id' | 'name' | 'filePath'>): void {
    this.runChained(() => this.adoptExternalCloudBinding(doc));
  }

  /**
   * 启动对账：已入库文档里事实行仍无上传记录的，逐个排定外部上传收编 ——
   * 覆盖“云端早就有旧版、本地一直不知道”的存量状态（天问 Web 直传等历史途径）。
   * 只做收编不动云端；同名多份或网络异常时静默放弃，下次提交/刷新自然重试。
   */
  reconcileExternalCloudBindings(): void {
    const localKnowledge = this.deps.localKnowledge;
    if (!localKnowledge || !this.deps.listKbDocuments || !this.deps.downloadKbDocument) return;
    const config = this.deps.getTianwenConfig();
    if (!config?.apiKey || !config.kbId) return;
    const ownerScope = this.deps.getOwnerScope();
    const tenantId = config.tianwenTenantId !== undefined && config.tianwenTenantId !== null
      ? String(config.tianwenTenantId)
      : undefined;
    const scope = { tenantId, knowledgeBaseId: config.kbId };
    for (const doc of localKnowledge.getState().documents) {
      const row = this.deps.store.findHistoryDocumentByPath(ownerScope, doc.filePath, scope);
      if (row && !row.uploaded) this.scheduleExternalBindingAdoption(doc);
    }
  }

  /**
   * 收编外部上传的天问文档（天问 Web 等途径上传、本地审计库没有上传记录的云端旧版）：
   *
   * 在当前知识库按文件名找**唯一**同名云端文档，下载其内容算出真实哈希后，把
   * uploaded / tianwenDocumentId / uploadedFileHash 写到该文档的事实行上 ——
   * “云端是否旧版”由内容对比诚实得出：本地内容确实领先 → 徽标与「解析」覆盖
   * 成立；云端已是新内容 → 自动判同步，不误报。收编不删除云端旧版（覆盖仍由
   * 用户点「解析」触发）、不上传任何内容；同名多份时放弃本次收编（防误删）。
   */
  private async adoptExternalCloudBinding(doc: Pick<LocalKbDocument, 'id' | 'name' | 'filePath'>): Promise<void> {
    const listKbDocuments = this.deps.listKbDocuments;
    const downloadKbDocument = this.deps.downloadKbDocument;
    if (!listKbDocuments || !downloadKbDocument) return;
    const config = this.deps.getTianwenConfig();
    if (!config?.apiKey || !config.kbId) return;
    const store = this.deps.store;
    const ownerScope = this.deps.getOwnerScope();
    const tenantId = config.tianwenTenantId !== undefined && config.tianwenTenantId !== null
      ? String(config.tianwenTenantId)
      : undefined;
    const scope = { tenantId, knowledgeBaseId: config.kbId };
    const row = store.findHistoryDocumentByPath(ownerScope, doc.filePath, scope);
    if (!row || row.uploaded) return; // 无事实行（未经检测）或已有本地记录：无需收编。

    let cloudDocs: TianwenKbDocument[];
    try {
      const response = await listKbDocuments(config, {
        knowledgeBaseId: config.kbId,
        keyword: doc.name,
        pageSize: 50,
      });
      // response.success === false：接口结构正常但业务失败，视为“云端暂不可查”。
      cloudDocs = response.data ?? [];
    } catch (error) {
      console.warn(`[KnowledgeAudit] External binding adoption aborted for ${doc.name}: cloud list failed`, error);
      return;
    }
    const target = normalizeKnowledgeDocName(doc.name);
    const matches = cloudDocs.filter((candidate) => {
      const cloudName = candidate.file_name || candidate.title || '';
      return Boolean(cloudName) && normalizeKnowledgeDocName(cloudName) === target;
    });
    if (matches.length === 0) return; // 云端确无同名文档：本地本来就未上传。
    if (matches.length > 1) {
      console.warn(
        `[KnowledgeAudit] External binding adoption skipped for ${doc.name}: ${matches.length} same-named Tianwen documents`,
      );
      return;
    }
    const cloud = matches[0];

    let downloadPath: string | undefined;
    try {
      const download = await downloadKbDocument(config, cloud.id, cloud.file_name);
      if (!download.success || !download.filePath) {
        console.warn(`[KnowledgeAudit] External binding adoption skipped for ${doc.name}: ${download.message ?? 'cloud download failed'}`);
        return;
      }
      downloadPath = download.filePath;
      const cloudHash = await sha256OfFile(downloadPath);
      // 网络往返期间行可能被真实上传/刷新替换：只收编仍然未绑定且未换代的行。
      const current = store.findHistoryDocumentByPath(ownerScope, doc.filePath, scope);
      if (!current || current.uploaded || current.fileId !== row.fileId) return;
      store.markDocumentUploaded(current.fileId, cloud.id, cloudHash);
      console.log(
        `[KnowledgeAudit] Adopted external Tianwen document ${cloud.id} as the uploaded copy of ${doc.name}`,
      );
      try {
        this.deps.notifyChanged({});
      } catch {
        // 推送失败不影响收编结果。
      }
    } catch (error) {
      console.warn(`[KnowledgeAudit] External binding adoption failed for ${doc.name}`, error);
      return;
    } finally {
      if (downloadPath) {
        try {
          fs.rmSync(downloadPath, { force: true });
        } catch {
          // 临时文件清理失败无需处理（临时目录自清理）。
        }
      }
    }
  }

  /**
   * 排定一次事实重提取（30 秒去抖：连续多次编辑只按最后一次的内容刷新）。
   * 刷新串联进全局执行队列，不与检测批次并发。
   */
  scheduleDocumentFactsRefresh(doc: Pick<LocalKbDocument, 'id' | 'filePath'>): void {
    const existing = this.factsRefreshTimers.get(doc.id);
    if (existing) clearTimeout(existing);
    const delay = this.deps.factsRefreshDebounceMs ?? KnowledgeAuditCoordinator.FACTS_REFRESH_DEBOUNCE_MS;
    const timer = setTimeout(() => {
      this.factsRefreshTimers.delete(doc.id);
      this.runChained(() => this.refreshDocumentFacts(doc.id));
    }, delay);
    timer.unref?.();
    this.factsRefreshTimers.set(doc.id, timer);
  }

  private runChained(operation: () => Promise<void>): void {
    this.runChain = this.runChain.then(operation).catch((error: unknown) => {
      console.error('[KnowledgeAudit] Chained operation failed:', error);
    });
  }

  /**
   * 重提取一份已入库文档的事实（当前库内副本内容）。
   *
   * - 旧版本的缓存行按路径删除：同一文档只按最新内容参与后续比较，不做自我对比；
   * - 上传状态与云端文档句柄结转到新行；uploadedFileHash 保留不变，
   *   “云端是否旧版”由它与新 fileHash 对比得出（文件改回已上传内容时自动复原）；
   * - 引用旧内容 file_id 的冲突关系与决策记录一并清理：旧事实不存在了。
   */
  private async refreshDocumentFacts(localDocumentId: string): Promise<void> {
    const store = this.deps.store;
    const ownerScope = this.deps.getOwnerScope();
    const doc = this.deps.localKnowledge?.getState().documents.find(
      (candidate) => candidate.id === localDocumentId,
    );
    if (!doc || !isSupportedKnowledgeAuditFile(doc.filePath) || !fs.existsSync(doc.filePath)) return;
    const previous = store.findHistoryDocumentByPath(ownerScope, doc.filePath);
    if (!previous) return; // 从未做过检测提取：没有可更新的事实。
    const fileHash = await sha256OfFile(doc.filePath);
    if (previous.fileHash === fileHash) {
      // 提取事实是否落后于行内容：更新分支已先把新哈希落库（徽标即时显示），
      // 此时 fileHash 相同但 knowledge.extractedAt 早于内容的 mtime → 仍要重提取。
      const claimsBehind = Boolean(
        previous.fileMtimeMs
          && previous.knowledge?.extractedAt
          && previous.knowledge.extractedAt < previous.fileMtimeMs,
      );
      if (!claimsBehind) {
        // 内容未变（可能改回了云端版本）；事实行从未上传过时顺带收编外部旧版。
        if (!previous.uploaded) this.scheduleExternalBindingAdoption(doc);
        return;
      }
    }
    const newFileId = newId('kref');
    const result = await parseLocalDocumentInWorker({
      fileId: newFileId,
      filePath: doc.filePath,
      fileHash,
    });
    if (result.ok === false) {
      // 解析失败保留旧事实：宁可旧基线，不可无基线。
      console.warn(`[KnowledgeAudit] Facts refresh parse failed for ${doc.name}: ${result.message}`);
      return;
    }
    const knowledge = await this.extractor.extract({ document: result.document });
    store.saveLocalDocument({
      fileId: newFileId,
      ownerScope,
      tenantId: previous.tenantId,
      knowledgeBaseId: previous.knowledgeBaseId,
      filePath: doc.filePath,
      fileName: previous.fileName,
      fileHash,
      fileMtimeMs: doc.mtimeMs,
      title: result.document.title,
      knowledge,
      uploaded: previous.uploaded,
      tianwenDocumentId: previous.tianwenDocumentId,
      uploadedFileHash: previous.uploadedFileHash,
    });
    store.deleteHistoryFootprints([previous.fileId], ownerScope);
    console.log(`[KnowledgeAudit] Refreshed local facts for admitted document: ${doc.name}`);
    if (!previous.uploaded) {
      // 事实行一直没有本地记录：刷新完成后顺带收编可能存在的外部云端旧版，
      // 让“不同步”徽标与文档配对对得上，无需用户再重传一遍。
      await this.adoptExternalCloudBinding(doc);
    }
    // 推空事件：渲染层重取任务列表，刷新“不同步”标记。
    try {
      this.deps.notifyChanged({});
    } catch {
      // 推送失败不影响刷新结果。
    }
  }

  /**
   * 覆盖重传：本地内容已更新、天问端仍是旧版的文档，重新过一遍检测放行
   * （命中“同路径 + 已上传 + 内容一致”的快速通道，不重跑冲突检测），
   * 上传成功后由 uploadSelected 删除云端旧文档（覆盖语义）。
   */
  async reuploadStaleDocuments(request: { filePaths: string[] }): Promise<KnowledgeStaleReuploadResponse> {
    const config = this.deps.getTianwenConfig();
    const ownerScope = this.deps.getOwnerScope();
    const results: KnowledgeStaleReuploadResultItem[] = [];
    for (const filePath of Array.from(new Set(request.filePaths))) {
      results.push(await this.reuploadOneStale(filePath, ownerScope, config));
    }
    return { results };
  }

  private async reuploadOneStale(
    filePath: string,
    ownerScope: string,
    config: TianwenConfig | undefined,
  ): Promise<KnowledgeStaleReuploadResultItem> {
    const fail = (message: string): KnowledgeStaleReuploadResultItem => ({
      filePath,
      state: KnowledgeStaleReuploadState.Failed,
      ok: false,
      message,
    });
    if (!config?.apiKey || !config.kbId) return fail('天问未连接，请先完成绑定');
    if (!fs.existsSync(filePath) || !isSupportedKnowledgeAuditFile(filePath)) {
      return fail('本地副本不存在或格式不支持');
    }
    const submitted = await this.submitBatch({
      filePaths: [filePath],
      sourceType: KnowledgeAuditSourceType.Manual,
    }, { force: true });
    if (!submitted.batchId) return fail('内容已被跳过，请在冲突检查中确认该文档');
    await this.runBatch(submitted.batchId);
    const [job] = this.deps.store.listJobs({ ownerScope, batchId: submitted.batchId });
    if (!job) return fail('未产生检测任务');
    if (job.status === Status.AwaitingReview) {
      return {
        filePath,
        state: KnowledgeStaleReuploadState.NeedsReview,
        ok: false,
        message: '重检发现待处理冲突，请在冲突检查中处理后再次上传',
      };
    }
    if (job.status !== Status.ReadyForSelection) {
      return fail(job.errorMessage ?? `任务状态为 ${job.status}，未达到可上传状态`);
    }
    this.deps.store.setSelection(job.jobId, true);
    const upload = await this.uploadSelected({ batchId: submitted.batchId, fileIds: [job.jobId] });
    const uploaded = upload.results[0];
    if (uploaded?.ok) return { filePath, state: KnowledgeStaleReuploadState.Uploaded, ok: true };
    return fail(uploaded?.errorMessage ?? '上传失败');
  }

  /**
   * 「删除解析」删云端成功后的本地配套：按云文档 id 清绑定，任务回可放行态，
   * 相关本地记录（含共享同一份云文档的同内容兄弟记录）回落「未解析」、可再点「解析」。
   * 云端可能已删成功但响应报错（404/超时），重置一律执行 —— 云端那份若还在，
   * 列表刷新会按文件名重新配对回「已解析」，菜单可重试。
   *
   * 与 handleLocalDocumentRemoved 语义相反：这里不删任何事实与冲突关系 ——
   * 删除解析只删云端那份解析，本地检查记录按语义保留。
   */
  resetCloudBinding(request: KnowledgeResetCloudBindingRequest): KnowledgeResetCloudBindingResponse {
    const ownerScope = this.deps.getOwnerScope();
    const affected = this.deps.store.resetCloudBindings(ownerScope, request.tianwenDocumentId);
    for (const job of affected) {
      this.emit(job.jobId, job.batchId, Status.ReadyForSelection);
    }
    if (affected.length > 0) {
      console.log(
        `[KnowledgeAudit] Cloud binding reset for a deleted document; ${affected.length} job(s) reverted to selectable`,
      );
    }
    return { affectedJobs: affected.map((job) => job.jobId) };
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
    // 关闭「自动冲突检查」时整条准入流水线（解析 + 提取 + 比较）都不跑，
    // 直接入库；但仍需算哈希并写最小事实行，admit 才拿得到 fileHash。
    const conflictDetectionEnabled = this.deps.getTianwenConfig()?.autoConflictCheck === true;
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
      const parsed = new Map<string, Awaited<ReturnType<typeof parseLocalDocumentInWorker>>>();
      const knowledgeByJob = new Map<string, LocalDocumentKnowledge>();

      // 阶段 1：hashing + parsing + extracting（受限并发，上限 4）。
      // 解析是同步 CPU、提取是网络等待：并发主要让提取请求相互重叠；总并发由
      // mapLimit 封顶，且全局执行队列保证同一时刻只有一个批次在跑。
      await mapLimit(jobs, KNOWLEDGE_AUDIT_MODEL_CONCURRENCY, (job) =>
        conflictDetectionEnabled
          ? this.runParsingPhases(job, parsed, knowledgeByJob)
          : this.runMinimalAuditPhases(job));

      // 阶段 2 前置：收集解析阶段回写的文件哈希（整文件级同内容判定用）。
      const fileHashByJobId = new Map<string, string>();
      for (const job of jobs) {
        const current = this.deps.store.getJob(job.jobId);
        if (current?.fileHash) fileHashByJobId.set(job.jobId, current.fileHash);
      }

      // 阶段 2：批次全部解析完成后再比较（§6.1）。比较/入库的任何异常都不允许
      // 让整批中断或让任务永久卡在「检测中」：出错按「无冲突」放开（fail-open）。
      try {
        await this.runComparisonPhases(batchId, jobs, knowledgeByJob, fileHashByJobId, parsed, conflictDetectionEnabled);
      } catch (error) {
        console.error(`[KnowledgeAudit] comparison phase aborted; releasing batch as no-conflict: ${batchId}`, error);
      }
      // 兜底要在自动入库之前：把仍停在中间态的任务先放开（就当没冲突），
      // 紧接着的自动入库才有机会把它们收进本地知识库，而不是留个 ready 空转。
      for (const current of this.deps.store.listJobs({ ownerScope: this.deps.getOwnerScope(), batchId })) {
        if (ComparisonPhaseBusyStatuses.has(current.status)) {
          console.warn(`[KnowledgeAudit] releasing stuck job "${current.fileName}" (was ${current.status}) as no-conflict`);
          this.deps.store.updateJob(current.jobId, { status: Status.ReadyForSelection });
          this.emit(current.jobId, batchId, Status.ReadyForSelection);
        }
      }
      try {
        this.admission.admitCleanJobs(batchId);
      } catch (error) {
        console.error(`[KnowledgeAudit] auto-admission failed for batch ${batchId}`, error);
      }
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

  /**
   * 候选对任一侧是否已失效：本任务或其所在批次被取消，或历史对侧文档已被删除。
   * 并发裁决期间列表可能刷新，落库前需复检。
   */
  private isPairInvalidated(jobId: string, pair: CandidateClaimPair, ownerScope: string): boolean {
    return this.isJobInvalidated(jobId) || (pair.right.isHistory
      ? !this.deps.store.hasHistoryDocument(pair.right.fileId, ownerScope)
      : this.isJobInvalidated(pair.right.fileId));
  }

  /**
   * 文档级版本族判断（与事实是否配对无关）：
   * 1. 文件名/标题带版本号（v1/v2、第 N 版）→ version；
   * 2. 标题主题相同，且任一侧正文有明确版本信号（替代/更新/延期）或不同生效日期 → version；
   * 3. 标题只差一个短限定词（精简/详细、北京/上海、摘要/全文）→ variant；
   * 4. 一篇的事实集合是另一篇的真子集（详略不同，且没有同属性矛盾）→ variant。
   *
   * 第 3/4 条不枚举具体词：短限定词用公共前后缀比例判断，详略关系用事实覆盖判断。
   */

  /** 取文档签名；给了缓存则按 fileId 记忆（比较阶段同一篇会与多个对侧配对）。 */
  private documentSignatureFor(
    doc: KnowledgeDocRef,
    cache?: Map<string, Set<string>>,
  ): Set<string> {
    const cached = cache?.get(doc.fileId);
    if (cached) return cached;
    const signature = documentSignature({
      summary: doc.knowledge.summary,
      keywords: doc.knowledge.keywords,
      claims: doc.knowledge.claims,
    });
    cache?.set(doc.fileId, signature);
    return signature;
  }

  private documentFamilyForPair(
    left: KnowledgeDocRef,
    right: KnowledgeDocRef,
    signatureCache?: Map<string, Set<string>>,
  ): DocumentFamilyKind | null {
    const fileFamily = documentFamilyKind(
      normalizeFileNameForRelation(left.fileName),
      normalizeFileNameForRelation(right.fileName),
    );
    if (fileFamily) return fileFamily;
    const titleFamily = documentTitleFamilyKind(left.title, right.title);
    if (titleFamily) return titleFamily;
    const leftTopic = normalizeDocumentTopic(left.title);
    const rightTopic = normalizeDocumentTopic(right.title);
    if (leftTopic && leftTopic === rightTopic) {
      if (hasVersionSignal(left.knowledge.claims) || hasVersionSignal(right.knowledge.claims)) {
        return 'version';
      }
      // 同主题、不同生效日期：后生效的一份替代前一份（如 A口径 / B口径）。
      // 但不能只凭标题主题撞名 + 日期不同就判版本演进——两个无关项目
      // （如都叫「项目计划」、都有「上线时间」但内容毫不相干）会因此被误报成
      // 假版本演进。必须同时满足「同一份东西」的内容证据：
      // 共享事实键（同主体+同属性）>= 2，或正文摘要相似度达到文档级阈值。
      const leftFrom = documentEffectiveDate(left.knowledge.claims);
      const rightFrom = documentEffectiveDate(right.knowledge.claims);
      if (leftFrom && rightFrom && leftFrom !== rightFrom) {
        const sharedKeys = sharedClaimCount(left.knowledge.claims, right.knowledge.claims);
        const contentSimilarity = similarityOfSignatures(
          this.documentSignatureFor(left, signatureCache),
          this.documentSignatureFor(right, signatureCache),
        );
        if (sharedKeys >= 2 || contentSimilarity >= DOCUMENT_SIMILARITY_THRESHOLD) return 'version';
        // 同主题 + 日期不同，但内容不相似、也没有共享事实：这是两个无关项目
        // 恰好撞了标题（如都叫「项目计划」、都写「上线时间」），不是同一份文档。
        // 当作不同侧面跳过事实比较，避免误报成假版本演进或日期冲突。
        return 'variant';
      }
    }

    // 标题/事实覆盖已经能确认的详略关系。
    if (isClaimDetailVariant(left.knowledge.claims, right.knowledge.claims)) return 'variant';

    // 文档级相似度：用摘要 + 关键词 + 事实做本地表示，判断两篇是不是在讲同一份东西。
    const similarity = similarityOfSignatures(
      this.documentSignatureFor(left, signatureCache),
      this.documentSignatureFor(right, signatureCache),
    );
    const sameDocument = similarity >= DOCUMENT_SIMILARITY_THRESHOLD
      || titleQualifierVariant(left.title, right.title);
    if (!sameDocument) return null;

    // 标题差异对应适用范围（生产版/北京版）时，仍按事实比较，不能当详略跳过。
    if (titleQualifierMatchesScope(left.title, right.title, left.knowledge.claims, right.knowledge.claims)) {
      return null;
    }

    // 共享事实键比例低 = 两篇在讲同一主题的不同侧面/不同详细程度；
    // 比例高 = 同一份文档的不同取值，交给事实级裁决（真实冲突或 same_fact）。
    // 事实太少（<4 条共享）时比率没有统计意义，只信标题/事实覆盖这类明确信号。
    const sharedCount = sharedClaimCount(left.knowledge.claims, right.knowledge.claims);
    if (sharedCount < 4) {
      return titleQualifierVariant(left.title, right.title) ? 'variant' : null;
    }
    if (sharedClaimKeyRatio(left.knowledge.claims, right.knowledge.claims) < 0.6) return 'variant';
    return null;
  }

  private async runParsingPhases(
    job: KnowledgeAuditJobRow,
    parsed: Map<string, Awaited<ReturnType<typeof parseLocalDocumentInWorker>>>,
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

      const result = await parseLocalDocumentInWorker({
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

      // 本地历史事实缓存（§6.2）。同路径先前行的上传状态结转：重检替换事实行时
      // 不能丢弃云端句柄（uploadedFileHash 仍描述云端那份内容，构成“不同步”语义）
      // ——否则覆盖重传找不到旧的云端文档，旧副本在云端彻底失联。
      const previousRow = store.findHistoryDocumentByPath(job.ownerScope, job.filePath);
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
        uploaded: previousRow?.uploaded,
        tianwenDocumentId: previousRow?.tianwenDocumentId,
        uploadedFileHash: previousRow?.uploadedFileHash,
      });

      // 提取完成、等待批次统一比较：单独状态让进度按“已提取文档数”推进。
      store.updateJob(job.jobId, { status: Status.Extracted });
      this.emit(job.jobId, job.batchId, Status.Extracted);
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

  /**
   * 关闭「自动冲突检查」时的最小准入：不解析、不提取事实，但仍要算文件哈希并写一条
   * 最小事实行。原因有两条：
   * 1) admit() 会重算文件哈希并要求与 job.fileHash 相等；submitBatch 建任务时 fileHash
   *    为空串，不落哈希则准入永远因 HashChanged 失败；
   * 2) 「未同步」徽标（handlers.getStaleTianwenDocumentId）与覆盖重传的云端句柄结转
   *    （读 previousRow）都依赖这条事实行。
   * 直接进 ready_for_selection，比较阶段不再产生任何冲突关系。
   */
  private async runMinimalAuditPhases(job: KnowledgeAuditJobRow): Promise<void> {
    const store = this.deps.store;
    try {
      if (this.isJobInvalidated(job.jobId)) return;
      store.updateJob(job.jobId, { status: Status.Hashing });
      this.emit(job.jobId, job.batchId, Status.Hashing);

      const fileHash = await sha256OfFile(job.filePath);
      if (this.isJobInvalidated(job.jobId)) return;
      const fileMtimeMs = fs.existsSync(job.filePath) ? Math.round(fs.statSync(job.filePath).mtimeMs) : undefined;
      store.updateJob(job.jobId, { fileHash, fileMtimeMs });

      // 同路径先前行的上传状态结转：与解析阶段一致，不能丢弃云端句柄
      // （uploadedFileHash 仍描述云端那份内容，构成“不同步”语义）。
      const previousRow = store.findHistoryDocumentByPath(job.ownerScope, job.filePath);
      store.saveLocalDocument({
        fileId: job.jobId,
        ownerScope: job.ownerScope,
        tenantId: job.tenantId,
        knowledgeBaseId: job.knowledgeBaseId,
        filePath: job.filePath,
        fileName: job.fileName,
        fileHash,
        fileMtimeMs,
        title: job.fileName,
        knowledge: {
          fileId: job.jobId,
          summary: '',
          keywords: [],
          entities: [],
          claims: [],
          extractionMode: KnowledgeExtractionMode.Rules,
          extractionConfidence: 0,
          extractedAt: Date.now(),
        },
        uploaded: previousRow?.uploaded,
        tianwenDocumentId: previousRow?.tianwenDocumentId,
        uploadedFileHash: previousRow?.uploadedFileHash,
      });

      store.updateJob(job.jobId, { status: Status.ReadyForSelection });
      this.emit(job.jobId, job.batchId, Status.ReadyForSelection);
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
    parsed: Map<string, Awaited<ReturnType<typeof parseLocalDocumentInWorker>>>,
    conflictDetectionEnabled: boolean,
  ): Promise<void> {
    const store = this.deps.store;
    const ownerScope = this.deps.getOwnerScope();
    // 「自动冲突检查」关闭时不比较：不写任何冲突关系（等价于“无冲突”），只走下面的终态
    // 循环把任务放开为 ready_for_selection。事实行已在准入阶段写好（最小或完整），入库不受影响。
    // 文档签名缓存：同一批文档互为对侧、又各自与历史文档配对，签名按 fileId
    // 只算一次，避免每个文档对都重建（大批次 × 200 条历史时的主进程同步开销）。
    const signatureCache = new Map<string, Set<string>>();
    for (const job of conflictDetectionEnabled ? jobs : []) {
      const knowledge = knowledgeByJob.get(job.jobId);
      if (!knowledge) continue; // 解析失败的 job 不参与比较。
      if (this.isJobInvalidated(job.jobId)) continue; // 已被同路径重提交失效。

      try {
      store.updateJob(job.jobId, { status: Status.Comparing });
      this.emit(job.jobId, batchId, Status.Comparing);

      // 本批次其他文档 + 本地历史事实缓存（§6.1/§6.2）。
      const batchOthers: KnowledgeDocRef[] = jobs
        .filter((other) => other.jobId !== job.jobId && knowledgeByJob.has(other.jobId) && !this.isJobInvalidated(other.jobId))
        .map((other) => ({
          fileId: other.jobId,
          fileName: other.fileName,
          filePath: other.filePath,
          title: parsedTitleOf(parsed, other.jobId),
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
            title: doc.title,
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

      const leftDoc: KnowledgeDocRef = {
        fileId: job.jobId,
        fileName: job.fileName,
        filePath: job.filePath,
        title: parsedTitleOf(parsed, job.jobId),
        keywords: knowledge.keywords,
        knowledge,
        isHistory: false,
        jobId: job.jobId,
        fileHash: leftFileHash,
      };

      // —— 文档级版本族收口（先于事实级比较）——
      // 同一份逻辑文档的「版本号」或「详细程度变体」不按事实逐条报冲突：
      // - version：整对只出一条 supersedes，不展开每条事实差异；
      // - variant：同一主题的不同详细程度（精简版/详细版），不构成冲突。
      const comparableDocs: KnowledgeDocRef[] = [];
      for (const other of representatives) {
        const family = this.documentFamilyForPair(leftDoc, other, signatureCache);
        if (!family) {
          comparableDocs.push(other);
          continue;
        }
        if (family !== 'version') continue;
        const sameContent = Boolean(leftFileHash && other.fileHash && leftFileHash === other.fileHash);
        if (sameContent) continue; // 内容相同的一对交给 duplicate 关系。
        const leftClaim = preferredEvidenceClaim(knowledge.claims);
        const rightClaim = preferredEvidenceClaim(other.knowledge.claims);
        store.saveRelation({
          relationId: `rel-ver-${[job.jobId, other.fileId].sort().join('::')}`,
          ownerScope,
          tenantId: job.tenantId,
          knowledgeBaseId: job.knowledgeBaseId,
          batchId,
          jobId: job.jobId,
          leftFileId: job.jobId,
          rightFileId: other.fileId,
          rightIsHistory: other.isHistory,
          rightFileName: other.fileName,
          relationType: KnowledgeRelationType.Supersedes,
          confidence: 0.85,
          subject: '文档版本',
          predicate: '文档版本',
          scopeOverlap: true,
          timeOverlap: 'yes',
          reason: '同一文档的不同版本，按版本演进处理（每个文档对只提示一次）',
          recommendation: 'suggest_supersedes',
          leftEvidence: leftClaim ? toEvidenceViews(leftClaim) : [],
          rightEvidence: rightClaim ? toEvidenceViews(rightClaim) : [],
        });
      }

      const matchResult = matchCandidateClaimPairs(leftDoc, comparableDocs);
      const candidates = matchResult.pairs;
      if (matchResult.truncated) {
        store.updateJob(job.jobId, { detectionTruncated: true });
      }

      // 先同步算规则裁决，并按原始顺序确定性地占用模型裁决预算；
      // 再把需要咨询模型的对按上限并发提交（网络等待），最后按原顺序落库。
      const planned: Array<{
        pair: CandidateClaimPair;
        ruleVerdict: JudgeResult;
        modelInput: ModelJudgeInput | null;
      }> = [];
      let modelJudged = 0;
      for (const pair of candidates) {
        if (this.isPairInvalidated(job.jobId, pair, ownerScope)) continue;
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

        // 模型结构化裁决（§10.4）：仅规则拿不准时咨询 ——
        // uncertain，或置信落在 0.65～0.85 的可能冲突区间（§10.5）。
        const needsModel =
          this.deps.modelClient !== null
          && this.deps.modelClient !== undefined
          && modelJudged < KNOWLEDGE_AUDIT_CANDIDATE_BUDGETS.maxModelJudgmentsPerBatch
          && (
            // 「仅记录、不判定冲突」的 uncertain（版本号差异等）不咨询模型，
            // 避免模型把它升级成阻断冲突。
            (ruleVerdict.relationType === KnowledgeRelationType.Uncertain
              && ruleVerdict.recommendation !== 'none')
            || (ruleVerdict.confidence
              >= KNOWLEDGE_AUDIT_CONFIDENCE.possibleThreshold
              && ruleVerdict.confidence < KNOWLEDGE_AUDIT_CONFIDENCE.highThreshold)
          );
        if (needsModel) modelJudged += 1;
        planned.push({
          pair,
          ruleVerdict,
          modelInput: needsModel
            ? { left: toModelJudgeSide(pair.left), right: toModelJudgeSide(pair.right) }
            : null,
        });
      }

      // 批量裁决：把需要咨询模型的对交给客户端分组并发，结果按下标放回。
      const modelClient = this.deps.modelClient;
      const modelPlannedIndices: number[] = [];
      const modelInputs: ModelJudgeInput[] = [];
      planned.forEach((item, index) => {
        if (item.modelInput) {
          modelPlannedIndices.push(index);
          modelInputs.push(item.modelInput);
        }
      });
      const modelVerdicts = modelClient && modelInputs.length > 0
        ? await modelClient.judgeRelations(modelInputs)
        : [];
      const modelVerdictByPlannedIndex = new Map<number, ModelJudgeVerdict | null>();
      modelPlannedIndices.forEach((plannedIndex, i) => {
        modelVerdictByPlannedIndex.set(plannedIndex, modelVerdicts[i] ?? null);
      });

      for (let index = 0; index < planned.length; index += 1) {
        const { pair, ruleVerdict, modelInput } = planned[index];
        const modelVerdict = modelVerdictByPlannedIndex.get(index) ?? null;

        let verdict = ruleVerdict;
        if (modelInput && modelVerdict) {
          // §8.3 兜底不可绕过：缺双边证据时模型结论不得为 contradicts/supersedes。
          // 同理，规则已判定「范围不重叠 / 取值不可比」时，不允许模型把差异升级成冲突。
          const lacksEvidence = !ruleVerdict.evidenceBothSides;
          const modelAssertsBlocking =
            modelVerdict.relationType === KnowledgeRelationType.Contradicts
            || modelVerdict.relationType === KnowledgeRelationType.Supersedes;
          const ruleAllowsBlocking = ruleVerdict.scopeOverlap
            && (ruleVerdict.relationType === KnowledgeRelationType.Uncertain
              || ruleVerdict.relationType === KnowledgeRelationType.Contradicts);
          verdict = modelAssertsBlocking && (lacksEvidence || !ruleAllowsBlocking)
            ? ruleVerdict
            : {
              ...ruleVerdict,
              relationType: modelVerdict.relationType,
              confidence: modelVerdict.confidence,
              scopeOverlap: modelVerdict.scopeOverlap,
              timeOverlap: modelVerdict.timeOverlap,
              reason: modelVerdict.reason,
              recommendation: modelVerdict.recommendation,
            };
        }
        // 模型 null（不可用/超时/非 JSON）→ 保留规则结果（§18 降级）。

        // A list refresh may have deleted either endpoint while the model was judging.
        if (this.isPairInvalidated(job.jobId, pair, ownerScope)) continue;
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
      } catch (error) {
        // 比较阶段任何异常都不得让整批中断、也不得让任务卡在 comparing：
        // 记日志后按“无冲突”放开该任务，由下面的终态循环落 ready_for_selection。
        console.error(
          `[KnowledgeAudit] comparison failed for "${job.fileName}"; releasing as no-conflict`,
          error,
        );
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

      // 上传的就是被检的那份源文件（知识库不存副本，本地记录与任务共用同一条路径）。
      const uploadPath = job.filePath;
      // 统一上传门禁（格式 ∩ 50 MB）；legacy / resumePendingJobs 的历史任务只在这里被 gate 到。
      // 文件缺失时门禁放行（ok:true），由下面的 checkUploadGate 报 FileMissing。
      const uploadGate = checkTianwenUploadGate(uploadPath);
      if (uploadGate.ok === false) {
        results.push({ fileId, ok: false, errorCode: uploadGate.code, errorMessage: uploadGate.message });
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
          store.markDocumentUploaded(job.jobId, uploadResult.documentId, job.fileHash);
          // 覆盖重传：同路径的缓存行（快速通道任务没有自己的行）结转云端句柄。
          // 行上的旧 tianwenDocumentId 指向云端旧版本 → 上传成功后删除它。
          const historyRow = store.findHistoryDocumentByPath(ownerScope, uploadPath);
          const staleCloudDocumentId = historyRow?.tianwenDocumentId
            && historyRow.tianwenDocumentId !== uploadResult.documentId
            ? historyRow.tianwenDocumentId
            : undefined;
          if (historyRow) {
            store.markDocumentUploaded(historyRow.fileId, uploadResult.documentId, job.fileHash);
          }
          if (staleCloudDocumentId) {
            this.deleteStaleCloudCopy(config, staleCloudDocumentId, job);
          }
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

  /**
   * 覆盖重传删除云端旧版本。删除失败只告警不回滚：新内容已在云端，
   * 旧副本留着属于“云端多一份旧文档”，下次覆盖仍会按行上句柄处理。
   */
  private async deleteStaleCloudCopy(config: TianwenConfig, documentId: string, job: KnowledgeAuditJobRow): Promise<void> {
    console.log(`[KnowledgeAudit] Overwriting: deleting stale Tianwen document ${documentId} for ${job.fileName}`);
    if (!this.deps.deleteFileFromKb) {
      console.warn(`[KnowledgeAudit] No Tianwen delete hook configured; stale cloud copy kept: ${documentId}`);
      return;
    }
    try {
      const deletion = await this.deps.deleteFileFromKb(config, documentId);
      if (!deletion.success) {
        console.warn(`[KnowledgeAudit] Failed to delete stale Tianwen copy ${documentId}: ${deletion.message ?? ''}`);
      }
    } catch (error) {
      console.warn('[KnowledgeAudit] Failed to delete stale Tianwen copy:', error);
    }
  }

  // —— 重启恢复（§12.2）——

  async resumePendingJobs(options?: { budgetMs?: number }): Promise<number> {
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
    // 墙钟预算：解析大文档是同步 CPU，启动恢复不能让批次循环无限期占住主进程事件
    // 循环。超预算即停，剩余批次保持可恢复状态，留给下次启动继续。未传预算时不设限。
    const deadline = options?.budgetMs != null ? Date.now() + options.budgetMs : Number.POSITIVE_INFINITY;
    let resumedBatches = 0;
    for (const batchId of batches) {
      if (Date.now() >= deadline) {
        console.warn(
          `[KnowledgeAudit] resume budget exhausted; ${batches.size - resumedBatches} batch(es) deferred to next start`,
        );
        break;
      }
      await this.runBatch(batchId);
      resumedBatches += 1;
      // 让出一个宏任务：批次之间给事件循环喘口气（窗口绘制、IPC、定时器才能插进来），
      // 否则连续批次会把主进程饿死。
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    this.admission.admitCleanJobs();
    return resumedBatches;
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
