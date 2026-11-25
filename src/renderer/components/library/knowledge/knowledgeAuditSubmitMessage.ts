import type { KnowledgeAuditSubmitBatchResponse } from '../../../../shared/knowledgeAudit/constants';

/** null means failure; an empty string means success that needs no notification. */
export function knowledgeAuditSubmitMessage(
  result: KnowledgeAuditSubmitBatchResponse | undefined,
  t: (key: string) => string,
  submittedKey = 'knowledgeAuditSubmitted',
  autoConflictCheck?: boolean,
): string | null {
  if (!result) return null;
  // 「自动冲突检查」只有显式开启才走检查；未配置和关闭一样没有"检查"这一步：
  // 文档直接入库，提示不再描述检测流程（也不报「已跳过已入库且内容未变」这类
  // 检测口径的计数）。
  if (autoConflictCheck !== true) {
    const messages: string[] = [];
    if (result.batchId && result.jobIds.length > 0) {
      messages.push(t('knowledgeAuditAddedDirect').replace('{count}', String(result.jobIds.length)));
    }
    // 上传门禁与开关无关：关闭冲突检查时超限文件同样被丢弃，用户要能看见。
    if ((result.oversizedCount ?? 0) > 0) {
      messages.push(t('knowledgeAuditSkippedOversized').replace('{count}', String(result.oversizedCount)));
    }
    return messages.join(' ');
  }
  const messages: string[] = [];
  if (result.batchId && result.jobIds.length > 0) {
    messages.push(t(submittedKey).replace('{count}', String(result.jobIds.length)));
  }
  if ((result.updatedCount ?? 0) > 0) {
    messages.push(t('knowledgeAuditUpdatedAdmitted').replace('{count}', String(result.updatedCount)));
  }
  if ((result.skippedCount ?? 0) > 0) {
    messages.push(t('knowledgeAuditSkippedUnchanged').replace('{count}', String(result.skippedCount)));
  }
  if ((result.oversizedCount ?? 0) > 0) {
    messages.push(t('knowledgeAuditSkippedOversized').replace('{count}', String(result.oversizedCount)));
  }
  if (messages.length > 0) return messages.join(' ');
  return (result.ignoredCount ?? 0) > 0 ? '' : null;
}
