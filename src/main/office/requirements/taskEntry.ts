/**
 * 任务入口（P1 步骤 1.1b/1.2，审查修复轮）：extract → validate → merge → report 调度。
 * 首个接线验收对象：Agent 经 MCP 桥实际调用本入口并取得结构化结果。
 *
 * 提交契约（审查问题 4，显式且强制）：
 *  - 默认 mode=merge：按稳定 ID 增量 upsert，分批提交安全，空批不清空；
 *  - mode=replace：全量替换，须 confirmReplace=true 且 expectedVersion 匹配当前台账版本；
 *  - 每次成功提交 ledgerVersion+1；批内重复 ID 拒绝。
 *
 * 边界（审查问题 5）：cwd 必须绝对且存在；来源路径必须绝对、不得位于任何任务工作区内；
 * taskId 白名单格式 + realpath  containment 由 workspace 层强制。
 * 与产品权限的关系：本入口经 loopback MCP 桥（secret 鉴权）暴露给网关，网关侧工具策略照常适用；
 * 桥请求不携带会话上下文，会话级 cwd 归属校验是已知限制（见 P1 报告），结构边界在此强制。
 */
import fs from 'fs';
import path from 'path';

import {
  ConfirmationDecision,
  EvidenceFormat,
  ExtractionStatus,
  REQUIREMENTS_WORKSPACE_DIR,
  RequirementsErrorClass,
  RequirementsTaskStage,
  SourceDocumentRole,
  SourceReadStatus,
  SubmitMode,
} from '../../../shared/office/requirements/constants';
import type {
  PendingRelationConfirmation,
  ProposedRequirement,
  Requirement,
  RequirementsTask,
  RequirementsTaskReport,
  RequirementsTaskRequest,
  SourceBlock,
  SourceCoverage,
  SourceDocument,
  TaskError,
} from '../../../shared/office/requirements/types';
import { confirmationFingerprint, mergeRequirements, type VersionRelation } from './merge';
import { parseDocxEvidence, parsePdfEvidence } from './parseAdapter';
import { buildReport, resolveTaskStatus, TOOL_LIMITATIONS } from './report';
import { validateProposedRequirement, validateRequirementIds } from './validate';
import { isVerificationStale, rulesIdentityMissing } from './verify';
import { createTask, loadTask, saveTaskFiles, type TaskWorkspaceFiles,workspaceRoot } from './workspace';

/** 本机能力边界声明（随报告交付；定义在 report，避免 verify↔taskEntry 循环依赖）。 */
export { TOOL_LIMITATIONS } from './report';

export interface StartTaskResult {
  task: RequirementsTask;
  blocks: SourceBlock[];
  coverage: SourceCoverage[];
  reused: boolean;
}

function extensionOf(filePath: string): string {
  return path.extname(filePath).toLowerCase().replace(/^\./, '');
}

/** 来源路径边界：绝对路径；词法与真实路径（realpath）均不得位于任何任务工作区内。 */
function assertSourcePathAllowed(sourcePath: string): string {
  if (!path.isAbsolute(sourcePath)) {
    throw new Error(`来源路径必须是绝对路径: ${JSON.stringify(sourcePath)}`);
  }
  const resolved = path.resolve(sourcePath);
  const assertNotInWorkspace = (p: string): void => {
    if (p.split(path.sep).includes(REQUIREMENTS_WORKSPACE_DIR)) {
      throw new Error(`来源路径不得位于任务工作区内（跨任务访问被拒绝）: ${sourcePath}`);
    }
  };
  assertNotInWorkspace(resolved);
  // 符号链接反例（审查问题 5）：工作区外的链接可能指向其他任务目录，须按真实路径校验
  try {
    assertNotInWorkspace(fs.realpathSync(resolved));
  } catch (error) {
    if (error instanceof Error && error.message.includes('任务工作区内')) throw error;
    // 文件不存在等 IO 错误交给后续读取阶段登记
  }
  return resolved;
}

/**
 * 会话归属边界钩子（审查问题 5）：桥请求无会话上下文，由接线层（main.ts）注入
 * "当前有效会话工作目录清单"。配置后 cwd 必须命中清单；未配置时仅结构边界生效（如实记录限制）。
 */
let allowedCwdsProvider: (() => string[]) | null = null;
export function configureRequirementsBoundary(deps: { getAllowedCwds?: () => string[] }): void {
  allowedCwdsProvider = deps.getAllowedCwds ?? null;
}

export function assertCwdAllowed(cwd: string): void {
  if (!allowedCwdsProvider) return;
  const allowed = allowedCwdsProvider().map(p => path.resolve(p));
  if (!allowed.includes(path.resolve(cwd))) {
    throw new Error(`cwd 不属于任何有效会话工作目录（会话归属校验拒绝）: ${cwd}`);
  }
}

/** extract 阶段：登记文件清单 + 证据解析 + 覆盖记录。 */
export async function startTask(request: RequirementsTaskRequest): Promise<StartTaskResult> {
  const cwd = request.cwd?.trim();
  if (!cwd || !path.isAbsolute(cwd)) throw new Error('cwd 必须是绝对路径');
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error(`cwd 不存在或不是目录: ${cwd}`);
  assertCwdAllowed(cwd);
  const { task, reused } = createTask(cwd, request.idempotencyKey);
  if (reused) {
    const files = loadTask(cwd, task.taskId)!;
    return { task: files.task, blocks: files.blocks, coverage: files.coverage, reused: true };
  }

  const documents: SourceDocument[] = [];
  const blocks: SourceBlock[] = [];
  const coverage: SourceCoverage[] = [];
  const errors: TaskError[] = [];

  let index = 0;
  for (const source of request.sources) {
    index += 1;
    const sourceId = `src-${index}`;
    const fileName = path.basename(source.path);
    let resolvedPath: string;
    try {
      resolvedPath = assertSourcePathAllowed(source.path);
    } catch (error) {
      errors.push({
        stage: RequirementsTaskStage.Extract,
        errorClass: RequirementsErrorClass.SourceUnreadable,
        message: error instanceof Error ? error.message : String(error),
        retryable: false,
        sourceId,
      });
      documents.push({
        id: sourceId, fileName, path: source.path, contentHash: '',
        role: source.role ?? SourceDocumentRole.Unknown, format: extensionOf(source.path),
        readStatus: SourceReadStatus.Failed, readFailureReason: '路径边界校验失败',
      });
      continue;
    }
    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(resolvedPath);
    } catch (error) {
      documents.push({
        id: sourceId,
        fileName,
        path: resolvedPath,
        contentHash: '',
        role: source.role ?? SourceDocumentRole.Unknown,
        format: extensionOf(resolvedPath),
        readStatus: SourceReadStatus.Failed,
        readFailureReason: `文件不可读: ${error instanceof Error ? error.message : String(error)}`,
      });
      errors.push({
        stage: RequirementsTaskStage.Extract,
        errorClass: RequirementsErrorClass.SourceMissing,
        message: `来源文件缺失或不可读: ${resolvedPath}`,
        retryable: false,
        sourceId,
      });
      continue;
    }
    const ext = extensionOf(resolvedPath);
    try {
      const parsed = ext === EvidenceFormat.Docx
        ? await parseDocxEvidence(buffer, fileName, resolvedPath)
        : ext === EvidenceFormat.Pdf
          ? await parsePdfEvidence(buffer, fileName, resolvedPath)
          : null;
      if (!parsed) {
        documents.push({
          id: sourceId, fileName, path: resolvedPath, contentHash: '',
          role: source.role ?? SourceDocumentRole.Unknown, format: ext,
          readStatus: SourceReadStatus.Failed, readFailureReason: `不支持的证据格式: .${ext}（P1 仅 docx/pdf）`,
        });
        errors.push({
          stage: RequirementsTaskStage.Extract,
          errorClass: RequirementsErrorClass.SourceUnreadable,
          message: `不支持的格式: ${resolvedPath}`,
          retryable: false,
          sourceId,
        });
        continue;
      }
      const document: SourceDocument = {
        ...parsed.document,
        id: sourceId,
        role: source.role ?? SourceDocumentRole.Unknown,
      };
      documents.push(document);
      for (const block of parsed.blocks) {
        blocks.push({ ...block, sourceId });
      }
      coverage.push({ ...parsed.coverage, sourceId });
      if (document.readFailureReason) {
        errors.push({
          stage: RequirementsTaskStage.Extract,
          errorClass: RequirementsErrorClass.SourceUnreadable,
          message: document.readFailureReason,
          retryable: false,
          sourceId,
        });
      }
    } catch (error) {
      documents.push({
        id: sourceId, fileName, path: resolvedPath, contentHash: '',
        role: source.role ?? SourceDocumentRole.Unknown, format: ext,
        readStatus: SourceReadStatus.Failed, readFailureReason: error instanceof Error ? error.message : String(error),
      });
      errors.push({
        stage: RequirementsTaskStage.Extract,
        errorClass: RequirementsErrorClass.SourceUnreadable,
        message: `解析失败: ${error instanceof Error ? error.message : String(error)}`,
        retryable: false,
        sourceId,
      });
    }
  }

  // 显式提及但缺失的附件：登记，不认定内容不存在
  for (const missing of request.missingAttachments ?? []) {
    index += 1;
    const sourceId = `src-${index}`;
    documents.push({
      id: sourceId, fileName: missing, path: '', contentHash: '',
      role: SourceDocumentRole.Unknown, format: extensionOf(missing),
      readStatus: SourceReadStatus.Failed, readFailureReason: '显式提及但文件缺失', referencedButMissing: true,
    });
    errors.push({
      stage: RequirementsTaskStage.Extract,
      errorClass: RequirementsErrorClass.SourceMissing,
      message: `附件缺失: ${missing}`,
      retryable: false,
      sourceId,
    });
  }

  task.documents = documents;
  task.errors = errors;
  task.status = resolveTaskStatus(documents, [], errors.length > 0);
  // 审查 C：startTask 的创建与解析结果持久化可检验的报告（修复 report:null 路径），
  // 未提交任何要求时状态为 extracting，报告与台账引用同一提交版本。
  const report = buildReport(task, coverage, [], [], TOOL_LIMITATIONS);
  const files: TaskWorkspaceFiles = { task, blocks, coverage, requirements: [], conflicts: [], relations: [], pending: [], decided: [], verification: [], report };
  saveTaskFiles(files);
  return { task, blocks, coverage, reused: false };
}

export interface SubmitOptions {
  /** 默认 merge（增量 upsert）；replace 须 confirmReplace + expectedVersion */
  mode?: typeof SubmitMode.Merge | typeof SubmitMode.Replace;
  expectedVersion?: number;
  confirmReplace?: boolean;
}

export interface SubmitRequirementsResult {
  report: RequirementsTaskReport;
  rejected: Array<{ requirementId?: string; errors: TaskError[] }>;
  /** 提交后的待确认队列快照（与台账同 commit） */
  pendingConfirmations: PendingRelationConfirmation[];
}

/** validate → merge → report 阶段。提交契约见文件头（审查问题 3/4）。 */
export function submitRequirements(
  cwd: string,
  taskId: string,
  proposed: ProposedRequirement[],
  relations: VersionRelation[] = [],
  options: SubmitOptions = {},
): SubmitRequirementsResult {
  const files = loadTask(cwd, taskId);
  if (!files) throw new Error(`task not found: ${taskId}`);
  return submitWithFiles(files, proposed, relations, options);
}

function relationKeyOf(relation: VersionRelation): string {
  return `${relation.addendumRequirementId}→${relation.supersedesRequirementId}`;
}

/**
 * 单 commit 提交核心（P2.0c）：队列变更与台账变更在同一次 saveTaskFiles 原子提交，
 * 消除"先队列后台账"的一致性窗口；供 submitRequirements 与 resolveConfirmation 共用。
 */
export function submitWithFiles(
  files: TaskWorkspaceFiles,
  proposed: ProposedRequirement[],
  relations: VersionRelation[] = [],
  options: SubmitOptions = {},
): SubmitRequirementsResult {
  const { task, blocks, coverage } = files;
  const mode = options.mode ?? SubmitMode.Merge;

  // 审查问题 3：批内重复 ID 在任何写入前拒绝整批——台账与版本号保持原样
  const duplicateErrors = validateRequirementIds(proposed as unknown as Requirement[]);
  if (duplicateErrors.length > 0) {
    const report = files.report ?? buildReport(task, coverage, files.requirements, files.conflicts, TOOL_LIMITATIONS);
    return {
      report,
      rejected: duplicateErrors.map(e => ({ requirementId: e.requirementId, errors: [e] })),
      pendingConfirmations: files.pending,
    };
  }

  let base: Requirement[];
  if (mode === SubmitMode.Replace) {
    if (options.confirmReplace !== true) {
      throw new Error('replace 模式须显式 confirmReplace=true（防误清空台账）');
    }
    if (options.expectedVersion !== task.ledgerVersion) {
      throw new Error(`replace 模式版本不匹配：expected=${String(options.expectedVersion)} current=${task.ledgerVersion}`);
    }
    base = [];
  } else {
    base = files.requirements; // merge：增量 upsert，空批不清空
  }

  const accepted: Requirement[] = [];
  const rejected: SubmitRequirementsResult['rejected'] = [];
  // 审查 B + 复核 P0-2：validate 错误按 requirementId 持久化（未解决项），
  // 本次成功更正（accepted 通过）才关闭该 ID 的旧错误；merge 错误每次反映当前状态。
  const acceptedIds = new Set<string>();
  if (files.requirements.length > 0 || base.length > 0) task.retryCount += 1;

  for (const item of proposed) {
    const result = validateProposedRequirement(item, task.documents, blocks);
    if (result.errors.length > 0) {
      // 审查 B：拒绝项记录错误后立即跳过 upsert，只有可受理项进入有效集合，
      // 错误值/非法结构/明确数值矛盾不得覆盖既有有效台账。
      rejected.push({ requirementId: item.id, errors: result.errors });
      continue;
    }
    accepted.push(result.requirement);
    acceptedIds.add(item.id);
  }

  // 审查 B（方案 §1.1.5）：全量替换遇任何硬错误不替换——台账、确认、回验保持原值。
  if (mode === SubmitMode.Replace && rejected.length > 0) {
    const currentReport = files.report ?? buildReport(task, coverage, files.requirements, files.conflicts, TOOL_LIMITATIONS);
    return { report: currentReport, rejected, pendingConfirmations: files.pending };
  }

  // 复核 P0-2：空 replace（无独立清空意图）不替换——清空需独立确认，防误清空。
  if (mode === SubmitMode.Replace && proposed.length === 0) {
    const currentReport = files.report ?? buildReport(task, coverage, files.requirements, files.conflicts, TOOL_LIMITATIONS);
    return { report: currentReport, rejected, pendingConfirmations: files.pending };
  }

  // 未解决 validate 错误（历史 + 本次新增），排除本次已成功更正的 ID；extract 缺口持续保留；merge 错误每次重建。
  const priorValidateErrors = task.errors.filter(e =>
    e.stage === RequirementsTaskStage.Validate && e.requirementId !== undefined && !acceptedIds.has(e.requirementId as string));
  const newValidateErrors = rejected.flatMap(r => r.errors);
  const errors: TaskError[] = [
    ...task.errors.filter(e => e.stage !== RequirementsTaskStage.Validate && e.stage !== RequirementsTaskStage.Merge),
    ...priorValidateErrors,
    ...newValidateErrors,
  ];

  // 按稳定 ID upsert
  const byId = new Map(base.map(r => [r.id, r]));
  for (const requirement of accepted) {
    const existing = byId.get(requirement.id);
    // 复核 P0-2：已 confirmed 的有效值不得被 needs_review 更新静默覆盖。
    // 同 ID 已确认项遇到待复核修改时，保留「上次有效值」（暂停无缺口交付），新提议作候选差异。
    if (existing && existing.extractionStatus === ExtractionStatus.Confirmed
      && requirement.extractionStatus !== ExtractionStatus.Confirmed) {
      continue;
    }
    byId.set(requirement.id, requirement);
  }
  const combined = [...byId.values()];

  // 审查问题 4：已持久化关系 + 本次关系一起重新核验，派生字段全量重算；
  // 同对关系以最新提交为准；被拒绝/失效的关系不持久化。
  // 复核 B-1：已持久化的无指纹旧关系保持缺指纹 → merge 判失效转待确认（不补签老指纹）。
  // 本次内部可信通道（userConfirmed:true）新提交的无指纹关系，由主进程现场补算确认指纹（绑定当前条款）。
  const byIdForFingerprint = new Map(combined.map(r => [r.id, r]));
  const relationByPair = new Map<string, VersionRelation>();
  for (const relation of files.relations) {
    relationByPair.set(`${relation.addendumRequirementId}→${relation.supersedesRequirementId}`, relation);
  }
  for (const relation of relations) {
    let r = relation;
    if (r.userConfirmed === true && r.confirmedFingerprint === undefined) {
      const prev = byIdForFingerprint.get(r.supersedesRequirementId);
      const next = byIdForFingerprint.get(r.addendumRequirementId);
      if (prev && next) {
        r = { ...r, confirmedFingerprint: confirmationFingerprint(r, prev, next, { documents: task.documents, blocks }) };
      }
    }
    relationByPair.set(`${r.addendumRequirementId}→${r.supersedesRequirementId}`, r);
  }
  const { requirements, conflicts, rejectedRelations, acceptedRelations, pendingConfirmations } = mergeRequirements(
    combined,
    [...relationByPair.values()],
    { documents: task.documents, blocks },
  );
  // 复核 P0-2：replace 遇关系拒绝（含不存在 ID/成环/缺依据）不替换旧集合。
  if (mode === SubmitMode.Replace && rejectedRelations.length > 0) {
    const currentReport = files.report ?? buildReport(task, coverage, files.requirements, files.conflicts, TOOL_LIMITATIONS);
    return {
      report: currentReport,
      rejected: rejectedRelations.map(r => ({ requirementId: r.relation.addendumRequirementId, errors: [{
        stage: RequirementsTaskStage.Merge,
        errorClass: RequirementsErrorClass.SchemaInvalid,
        message: `版本关系被拒绝：${r.reason}`,
        retryable: false,
      }] })),
      pendingConfirmations: files.pending,
    };
  }
  for (const rejectedRelation of rejectedRelations) {
    errors.push({
      stage: RequirementsTaskStage.Merge,
      errorClass: RequirementsErrorClass.SchemaInvalid,
      message: `版本关系被拒绝：${rejectedRelation.reason}（${rejectedRelation.relation.addendumRequirementId} → ${rejectedRelation.relation.supersedesRequirementId}）`,
      retryable: false,
    });
  }

  task.ledgerVersion += 1;
  task.status = resolveTaskStatus(task.documents, requirements, errors.length > 0);
  task.errors = errors;

  // 队列同步（内存内，随本次 commit 原子落盘）：已接受/已拒绝键出队；新候选入队；
  // replace 后指向已删除要求的候选出队。
  const acceptedKeys = new Set(acceptedRelations.map(relationKeyOf));
  const rejectedKeys = new Set(files.decided.filter(d => d.decision === ConfirmationDecision.Reject).map(d => d.relationKey));
  const liveIds = new Set(requirements.map(r => r.id));
  const kept = files.pending.filter(p =>
    !acceptedKeys.has(p.relationKey) && !rejectedKeys.has(p.relationKey)
    && liveIds.has(p.relation.addendumRequirementId) && liveIds.has(p.relation.supersedesRequirementId));
  // 审查 A：保留旧待确认候选时，按当前条款重算内容指纹；实质变化则递增候选版本并更新引文，
  // 否则候选项仍指向旧值。无关变更不改候选版本（指纹不变）。
  const byIdCurrent = new Map(requirements.map(r => [r.id, r]));
  for (const p of kept) {
    const prev = byIdCurrent.get(p.relation.supersedesRequirementId);
    const next = byIdCurrent.get(p.relation.addendumRequirementId);
    if (!prev || !next) continue;
    const fresh = confirmationFingerprint(p.relation, prev, next, { documents: task.documents, blocks });
    if (p.fingerprint !== undefined && p.candidateRevision !== undefined && p.fingerprint === fresh) continue;
    p.fingerprint = fresh;
    p.candidateRevision = (p.candidateRevision ?? 0) + 1;
    p.supersededQuote = prev.source.quote;
    p.addendumQuote = next.source.quote;
  }
  const keptKeys = new Set(kept.map(p => p.relationKey));
  const newlyEnqueued: string[] = [];
  for (const candidate of pendingConfirmations) {
    const key = relationKeyOf(candidate.relation);
    if (rejectedKeys.has(key) || acceptedKeys.has(key) || keptKeys.has(key)) continue;
    kept.push({
      taskId: task.taskId,
      relationKey: key,
      relation: candidate.relation,
      supersededQuote: candidate.supersededQuote,
      addendumQuote: candidate.addendumQuote,
      createdAt: Date.now(),
      candidateRevision: 1,
      fingerprint: candidate.fingerprint,
    });
    keptKeys.add(key);
    newlyEnqueued.push(key);
  }
  files.pending = kept;

  // 复核 B-3：入队提示从最终队列生成，只反映本次实际新入队的候选；
  // 被拒绝键抑制、已存在键跳过的候选不产生「已加入队列」提示。
  for (const key of newlyEnqueued) {
    errors.push({
      stage: RequirementsTaskStage.Merge,
      errorClass: RequirementsErrorClass.SchemaInvalid,
      message: `依据可定位但覆盖关系待可信用户确认；双方保留待复核，已加入界面确认队列（${key}）`,
      retryable: false,
    });
  }
  task.errors = errors;

  // 审查修复三轮 1：保存前校验任务版本，防并发覆盖
  const freshCheck = loadTask(path.dirname(path.dirname(task.workspacePath)), task.taskId);
  if (!freshCheck || freshCheck.task.ledgerVersion !== task.ledgerVersion - 1) {
    throw new Error('台账版本在提交期间变化，请重试提交');
  }
  const report = buildReport(task, coverage, requirements, conflicts, TOOL_LIMITATIONS);
  saveTaskFiles({ task, blocks, coverage, requirements, conflicts, relations: acceptedRelations, pending: files.pending, decided: files.decided, verification: [], report });
  return { report, rejected, pendingConfirmations: files.pending };
}

export function getTaskReport(cwd: string, taskId: string): RequirementsTaskReport | null {
  const files = loadTask(cwd, taskId);
  if (!files) return null;
  const stale = isVerificationStale(files);
  // 审查修复 3：失效时重建报告（失效结果不计入有效通过统计，门标须重新回验）
  if (stale) {
    const historicalGaps = files.verifyBinding?.parseGaps?.map(g => `[上次回验历史缺口] ${g}（当前产物待重验，覆盖状态未知）`) ?? [];
    return buildReport(files.task, files.coverage, files.requirements, files.conflicts, TOOL_LIMITATIONS, files.verification, files.verifyBinding?.bindingHash, true, rulesIdentityMissing(), historicalGaps);
  }
  if (files.report) return files.report;
  return buildReport(files.task, files.coverage, files.requirements, files.conflicts, TOOL_LIMITATIONS, files.verification, files.verifyBinding?.bindingHash, false, rulesIdentityMissing());
}

/** 供测试与诊断：任务当前 observable 状态。 */
export function getTaskStatus(cwd: string, taskId: string): RequirementsTask['status'] | null {
  return loadTask(cwd, taskId)?.task.status ?? null;
}

export { workspaceRoot };