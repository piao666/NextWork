/**
 * 报告组装（P1 步骤 1.2）：覆盖、冲突、未确认、验证状态各自可见；
 * 未知不折算通过；格式/要求/法律判断不合并成整体合规结论。
 */
import {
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
): RequirementsTaskReport {
  const byStatus: RequirementsTaskReport['requirementStats']['byStatus'] = {
    [ExtractionStatus.Proposed]: 0,
    [ExtractionStatus.Confirmed]: 0,
    [ExtractionStatus.NeedsReview]: 0,
    [ExtractionStatus.Conflicted]: 0,
  };
  const byCategory: RequirementsTaskReport['requirementStats']['byCategory'] = {};
  let mandatoryConfirmed = 0;
  for (const requirement of requirements) {
    byStatus[requirement.extractionStatus] += 1;
    byCategory[requirement.category] = (byCategory[requirement.category] ?? 0) + 1;
    if (requirement.extractionStatus === ExtractionStatus.Confirmed && requirement.strength === RequirementStrength.Mandatory) {
      mandatoryConfirmed += 1;
    }
  }

  const needsReview: RequirementsTaskReport['needsReview'] = [];
  for (const requirement of requirements) {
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

  const verificationSummary = {
    checked: 0, passed: 0, failed: 0, needsReview: 0, uncheckable: 0, notApplicable: 0, notChecked: 0,
  };
  const byReqId = new Map(verification.map(v => [v.requirementId, v]));
  const effectiveStatus = (requirement: Requirement): VerificationStatus =>
    byReqId.get(requirement.id)?.status ?? requirement.verification.status;
  for (const requirement of requirements) {
    switch (effectiveStatus(requirement)) {
      case VerificationStatus.Passed: verificationSummary.passed += 1; verificationSummary.checked += 1; break;
      case VerificationStatus.Failed: verificationSummary.failed += 1; verificationSummary.checked += 1; break;
      case VerificationStatus.NeedsReview: verificationSummary.needsReview += 1; break;
      case VerificationStatus.Uncheckable: verificationSummary.uncheckable += 1; break;
      case VerificationStatus.NotApplicable: verificationSummary.notApplicable += 1; break;
      default: verificationSummary.notChecked += 1; break;
    }
  }

  // 交付门（P2.0d）：failed 的 mandatory confirmed 阻止交付；缺口允许带缺口交付但须展示
  const reasons: string[] = [];
  const gaps: string[] = [];
  for (const requirement of requirements) {
    const status = effectiveStatus(requirement);
    const isMandatoryConfirmed = requirement.strength === RequirementStrength.Mandatory
      && requirement.extractionStatus === ExtractionStatus.Confirmed;
    if (status === VerificationStatus.Failed && isMandatoryConfirmed) {
      reasons.push(`${requirement.id}（${requirement.subject}）回验不通过，阻止交付`);
    }
    if (isMandatoryConfirmed && (status === VerificationStatus.NotChecked || status === VerificationStatus.Uncheckable || status === VerificationStatus.NeedsReview)) {
      gaps.push(`${requirement.id}（${requirement.subject}）${status}：带缺口交付须展示`);
    }
  }

  return {
    task,
    coverage,
    requirementStats: { total: requirements.length, byStatus, byCategory, mandatoryConfirmed },
    conflicts,
    needsReview,
    verificationSummary,
    toolLimitations,
    deliveryGate: { blocked: reasons.length > 0, reasons, gaps, bindingHash, stale },
  };
}

/** 任务终态：有缺口（失败/截断/缺失附件/未确认）→ partial，不折算 completed。 */
export function resolveTaskStatus(
  documents: SourceDocument[],
  requirements: Requirement[],
  hasErrors: boolean,
): RequirementsTaskReport['task']['status'] {
  const gap = hasErrors
    || documents.some(d => d.referencedButMissing || d.readFailureReason)
    || requirements.some(r => r.extractionStatus !== ExtractionStatus.Confirmed);
  return gap ? RequirementsTaskStatus.Partial : RequirementsTaskStatus.Completed;
}