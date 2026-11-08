import type { KnowledgeAuditSubmitBatchResponse } from '../../../../shared/knowledgeAudit/constants';

/** A skipped unchanged file is a successful no-op, not a failed submission. */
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
  if ((result.skippedCount ?? 0) > 0) {
    messages.push(t('knowledgeAuditSkippedUnchanged').replace('{count}', String(result.skippedCount)));
  }
  return messages.length > 0 ? messages.join(' ') : null;
}
