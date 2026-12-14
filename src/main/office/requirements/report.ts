/**
 * 报告组装（P1 步骤 1.2）：覆盖、冲突、未确认、验证状态各自可见；
 * 未知不折算通过；格式/要求/法律判断不合并成整体合规结论。
 */
import {
  ConflictResolution,
  ContentCheckStatus,
  ExtractionStatus,
  RequirementsTaskStage,
  RequirementsTaskStatus,
  RequirementStrength,
  VerificationStatus,
} from '../../../shared/office/requirements/constants';
import type {
  ConflictGroup,
  Requirement,
  RequirementsTask,
  RequirementsTaskReport,
  SourceCoverage,
  SourceDocument,
  VerificationResult,
} from '../../../shared/office/requirements/types';

/** 本机能力边界声明（随报告交付；P0 能力矩阵 + P1 修复轮口径）。 */
export const TOOL_LIMITATIONS = [
  'DOCX 锚点为正文块序号/表格坐标（含嵌套路径），无渲染页码（未渲染不虚构页码）',
  'PDF 锚点为页号，无表格坐标；逐页空文本（空白或扫描）标待复核；本机 OCR 不可用',
  'PDF 超过 maxPages 截断、DOCX 超过条目上限失败、未识别结构降级提取均记入覆盖报告',
  'confirmed 仅表示来源锚点已核验且可确定字段一致；语义与强制性无明确依据时待人工复核',
  '语义响应、法律判断、签章真实性只能人工复核，不自动判定废标',
];

export function buildReport(
  task: RequirementsTask,
  coverage: SourceCoverage[],
  requirements: Requirement[],
  conflicts: ConflictGroup[],
  toolLimitations: string[],
  verification: VerificationResult[] = [],
  bindingHash?: string,
  stale?: boolean,
  rulesIdentityMissing?: boolean,
  extraGaps?: string[],
): RequirementsTaskReport {
  // 审查修复 5：已被替代要求保留历史证据但不作现行要求统计/阻止交付
  const active = requirements.filter(r => !r.supersededBy);
  const byStatus: RequirementsTaskReport['requirementStats']['byStatus'] = {
    [ExtractionStatus.Proposed]: 0,
    [ExtractionStatus.Confirmed]: 0,
    [ExtractionStatus.NeedsReview]: 0,
    [ExtractionStatus.Conflicted]: 0,
  };
  const byCategory: RequirementsTaskReport['requirementStats']['byCategory'] = {};
  let mandatoryConfirmed = 0;
  for (const requirement of active) {
    byStatus[requirement.extractionStatus] += 1;
    byCategory[requirement.category] = (byCategory[requirement.category] ?? 0) + 1;
    if (requirement.extractionStatus === ExtractionStatus.Confirmed && requirement.strength === RequirementStrength.Mandatory) {
      mandatoryConfirmed += 1;
    }
  }

  const needsReview: RequirementsTaskReport['needsReview'] = [];
  for (const requirement of active) {
    if (requirement.extractionStatus === ExtractionStatus.NeedsReview) {
      const unverifiable = requirement.contentChecks.filter(c => c.status !== ContentCheckStatus.Consistent).map(c => `${c.field}:${c.detail ?? c.status}`);
      needsReview.push({
        requirementId: requirement.id,
        reason: unverifiable.length > 0 ? unverifiable.join('；') : '模糊/缺依据/推断项，待人工确认',
      });
    }
  }
  for (const doc of task.documents) {
    if (doc.referencedButMissing) {
      needsReview.push({ sourceId: doc.id, reason: `附件缺失：${doc.fileName}（未读取内容不认定不存在）` });
    }
    if (doc.readFailureReason) {
      needsReview.push({ sourceId: doc.id, reason: doc.readFailureReason });
    }
  }
  // 逐页待复核缺口（部分扫描/空白页）必须进报告（审查问题 1）
  for (const cov of coverage) {
    for (const reviewPage of cov.reviewPages ?? []) {
      needsReview.push({ sourceId: cov.sourceId, reason: `第 ${reviewPage.page} 页：${reviewPage.reason}` });
    }
  }
  // 被拒绝的版本关系：双方保留待确认（审查问题 3）
  for (const error of task.errors) {
    if (error.stage === RequirementsTaskStage.Merge) {
      needsReview.push({ reason: error.message });
    }
  }
  // 审查 B：被拒绝的要求更新（validate 阶段错误）列为未解决问题，报告中可见
  for (const error of task.errors) {
    if (error.stage === RequirementsTaskStage.Validate) {
      needsReview.push({ requirementId: error.requirementId, reason: `要求更新被拒绝（未解决）：${error.message}` });
    }
  }

  const verificationSummary = {
    checked: 0, passed: 0, failed: 0, needsReview: 0, uncheckable: 0, notApplicable: 0, notChecked: 0,
  };
  const byReqId = new Map(verification.map(v => [v.requirementId, v]));
  const effectiveStatus = (requirement: Requirement): VerificationStatus =>
    byReqId.get(requirement.id)?.status ?? requirement.verification.status;
  // 审查修复 3：失效结果排除出有效通过统计（全部计 notChecked，门标须重新回验）
  for (const requirement of active) {
    const status = stale ? VerificationStatus.NotChecked : effectiveStatus(requirement);
    switch (status) {
      case VerificationStatus.Passed: verificationSummary.passed += 1; verificationSummary.checked += 1; break;
      case VerificationStatus.Failed: verificationSummary.failed += 1; verificationSummary.checked += 1; break;
      case VerificationStatus.NeedsReview: verificationSummary.needsReview += 1; break;
      case VerificationStatus.Uncheckable: verificationSummary.uncheckable += 1; break;
      case VerificationStatus.NotApplicable: verificationSummary.notApplicable += 1; break;
      default: verificationSummary.notChecked += 1; break;
    }
  }

  // 交付门（P2.0d + 审查修复 3/4）：failed mandatory confirmed 阻止；失效须重验；
  // 缺口统一汇总：来源覆盖缺口 + 未确认要求 + 未解决冲突 + 回验缺口
  const reasons: string[] = [];
  const gaps: string[] = [];
  for (const update of task.reviewUpdates ?? []) {
    const reason = '要求 ' + update.id + ' 有待复核修改，保留上次有效值';
    needsReview.push({ requirementId: update.id, reason });
    gaps.push(reason);
  }
  for (const error of task.errors) {
    if (error.stage === RequirementsTaskStage.Validate || error.stage === RequirementsTaskStage.Merge) {
      gaps.push(error.message);
    }
  }
  if (!requirements.length) gaps.push('尚无已核验的要求清单');
  if (stale && mandatoryConfirmed > 0) {
    reasons.push('回验结果已失效（产物/要求/模板/规则变化），须重新回验后方可交付');
  }
  for (const requirement of active) {
    const status = stale ? VerificationStatus.NotChecked : effectiveStatus(requirement);
    const isMandatoryConfirmed = requirement.strength === RequirementStrength.Mandatory
      && requirement.extractionStatus === ExtractionStatus.Confirmed;
    if (!stale && status === VerificationStatus.Failed && isMandatoryConfirmed) {
      reasons.push(`${requirement.id}（${requirement.subject}）回验不通过，阻止交付`);
    }
    if (isMandatoryConfirmed && (status === VerificationStatus.NotChecked || status === VerificationStatus.Uncheckable || status === VerificationStatus.NeedsReview)) {
      gaps.push(`${requirement.id}（${requirement.subject}）${status}：带缺口交付须展示`);
    }
    // 未确认但可能具强制性的要求（needs_review/proposed/conflicted 且 mandatory/unknown）
    if (requirement.extractionStatus !== ExtractionStatus.Confirmed
      && (requirement.strength === RequirementStrength.Mandatory || requirement.strength === RequirementStrength.Unknown)) {
      gaps.push(`${requirement.id}（${requirement.subject}）未确认（${requirement.extractionStatus}）且可能具强制性：须人工确认`);
    }
  }
  // 来源覆盖缺口统一进交付门
  for (const doc of task.documents) {
    if (doc.referencedButMissing) gaps.push(`来源缺口：附件缺失 ${doc.fileName}`);
    if (doc.readFailureReason) gaps.push(`来源缺口：${doc.fileName} ${doc.readFailureReason}`);
  }
  for (const cov of coverage) {
    if (cov.truncation) gaps.push(`来源缺口：${cov.sourceId} 截断 ${cov.truncation.limit}/${cov.truncation.actual} ${cov.truncation.unit}`);
    for (const rp of cov.reviewPages ?? []) gaps.push(`来源缺口：${cov.sourceId} 第 ${rp.page} 页 ${rp.reason}`);
    for (const fp of cov.failedPages ?? []) gaps.push(`来源缺口：${cov.sourceId} 第 ${fp.page} 页解析失败 ${fp.reason}`);
  }
  for (const g of extraGaps ?? []) gaps.push(g);
  // 审查修复三轮 4：规则身份不可读显式进缺口（不得把 unknown 当稳定版本）
  if (rulesIdentityMissing) {
    gaps.push('规则身份不可读：回验绑定不完整，须修复规则读取后重新回验');
  }
  // 未解决冲突进交付门缺口
  for (const conflict of conflicts) {
    if (conflict.resolution === ConflictResolution.Open) {
      gaps.push(`未解决冲突 ${conflict.id}（${conflict.requirementIds.join('/')}）：${conflict.reason}`);
    }
  }

  return {
    task,
    coverage,
    requirementStats: { total: active.length, byStatus, byCategory, mandatoryConfirmed, superseded: requirements.length - active.length },
    conflicts,
    needsReview,
    verificationSummary,
    toolLimitations,
    deliveryGate: { blocked: reasons.length > 0, reasons, gaps, reverifyRequired: Boolean(stale), bindingHash, stale },
  };
}

/** 任务终态：有缺口（失败/截断/缺失附件/未确认）→ partial；尚未提交任何要求 → extracting，不折算 completed。 */
export function resolveTaskStatus(
  documents: SourceDocument[],
  requirements: Requirement[],
  hasErrors: boolean,
): RequirementsTaskReport['task']['status'] {
  const readGap = hasErrors
    || documents.some(d => d.referencedButMissing || d.readFailureReason);
  if (readGap) return RequirementsTaskStatus.Partial;
  // 审查 C：解析完成 ≠ 提取完成。零条要求须区分「未开始提取」与「已审阅且确认零项」；
  // 后者需显式收尾依据（finalize），当前无此动作时不得报 completed。
  if (requirements.length === 0) return RequirementsTaskStatus.Extracting;
  const hasUnconfirmed = requirements.some(r => r.extractionStatus !== ExtractionStatus.Confirmed);
  return hasUnconfirmed ? RequirementsTaskStatus.Partial : RequirementsTaskStatus.Completed;
}