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
} from '../../../shared/office/requirements/types';

export function buildReport(
  task: RequirementsTask,
  coverage: SourceCoverage[],
  requirements: Requirement[],
  conflicts: ConflictGroup[],
  toolLimitations: string[],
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
  for (const requirement of requirements) {
    switch (requirement.verification.status) {
      case VerificationStatus.Passed: verificationSummary.passed += 1; verificationSummary.checked += 1; break;
      case VerificationStatus.Failed: verificationSummary.failed += 1; verificationSummary.checked += 1; break;
      case VerificationStatus.NeedsReview: verificationSummary.needsReview += 1; break;
      case VerificationStatus.Uncheckable: verificationSummary.uncheckable += 1; break;
      case VerificationStatus.NotApplicable: verificationSummary.notApplicable += 1; break;
      default: verificationSummary.notChecked += 1; break;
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