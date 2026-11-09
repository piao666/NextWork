import type { KnowledgeAuditSubmitBatchResponse } from '../../../../shared/knowledgeAudit/constants';

/** null means failure; an empty string means success that needs no notification. */
export function knowledgeAuditSubmitMessage(
  result: KnowledgeAuditSubmitBatchResponse | undefined,
  t: (key: string) => string,
  submittedKey = 'knowledgeAuditSubmitted',
): string | null {
  if (!result) return null;
  const messages: string[] = [];
  if (result.batchId && result.jobIds.length > 0) {
    messages.push(t(submittedKey).replace('{count}', String(result.jobIds.length)));
  }
  if ((result.overwritingCount ?? 0) > 0) {
    messages.push(t('knowledgeAuditOverwriteStarted').replace('{count}', String(result.overwritingCount)));
  }
  if ((result.skippedCount ?? 0) > 0) {
    messages.push(t('knowledgeAuditSkippedUnchanged').replace('{count}', String(result.skippedCount)));
  }
  if (messages.length > 0) return messages.join(' ');
  return (result.ignoredCount ?? 0) > 0 ? '' : null;
}
