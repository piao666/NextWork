import type { KnowledgeAuditSubmitBatchResponse } from '../../../../shared/knowledgeAudit/constants';

/** null means failure; an empty string means success that needs no notification. */
export function knowledgeAuditSubmitMessage(
  result: KnowledgeAuditSubmitBatchResponse | undefined,
  t: (key: string) => string,
  submittedKey = 'knowledgeAuditSubmitted',
  autoConflictCheck?: boolean,
): string | null {
  if (!result) return null;
  // 「自动冲突检查」关闭时没有"检查"这一步：文档直接入库，提示不再描述检测流程
  //（也不报「已跳过已入库且内容未变」这类检测口径的计数）。
  if (autoConflictCheck === false) {
    return result.batchId && result.jobIds.length > 0
      ? t('knowledgeAuditAddedDirect').replace('{count}', String(result.jobIds.length))
      : '';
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
  if (messages.length > 0) return messages.join(' ');
  return (result.ignoredCount ?? 0) > 0 ? '' : null;
}
