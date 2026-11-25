import { afterEach, describe, expect, test, vi } from 'vitest';

import type { KnowledgeAuditSubmitBatchResponse } from '../../../../shared/knowledgeAudit/constants';
import { i18nService, type LanguageType } from '../../../services/i18n';
import { knowledgeAuditSubmitMessage } from './knowledgeAuditSubmitMessage';

vi.mock('../../../services/config', () => ({ configService: {} }));

const t = (key: string): string => i18nService.t(key);

afterEach(() => i18nService.setLanguage('zh', { persist: false }));

describe('knowledgeAuditSubmitMessage', () => {
  test.each<LanguageType>(['zh', 'en'])('renders actual submitted and unchanged counts in %s', (language) => {
    i18nService.setLanguage(language, { persist: false });
    const result = { batchId: 'batch-1', jobIds: ['job-1', 'job-2'], skippedCount: 3 };
    const message = knowledgeAuditSubmitMessage(result, t, 'knowledgeAuditSubmitted', true);
    expect(message).toBe([
      t('knowledgeAuditSubmitted').replace('{count}', '2'),
      t('knowledgeAuditSkippedUnchanged').replace('{count}', '3'),
    ].join(' '));
    expect(message).not.toContain('{count}');
    expect(message).not.toContain('knowledgeAuditSkippedUnchanged');
  });

  test.each<LanguageType>(['zh', 'en'])('all skipped is informative without a zero-submitted message in %s', (language) => {
    i18nService.setLanguage(language, { persist: false });
    expect(knowledgeAuditSubmitMessage({ batchId: '', jobIds: [], skippedCount: 4 }, t, 'knowledgeAuditSubmitted', true))
      .toBe(t('knowledgeAuditSkippedUnchanged').replace('{count}', '4'));
  });

  test.each<LanguageType>(['zh', 'en'])('renders the updated-admitted count in %s', (language) => {
    i18nService.setLanguage(language, { persist: false });
    const result = { batchId: 'batch-1', jobIds: ['job-1'], updatedCount: 2, skippedCount: 1 };
    const message = knowledgeAuditSubmitMessage(result, t, 'knowledgeAuditSubmitted', true);
    expect(message).toBe([
      t('knowledgeAuditSubmitted').replace('{count}', '1'),
      t('knowledgeAuditUpdatedAdmitted').replace('{count}', '2'),
      t('knowledgeAuditSkippedUnchanged').replace('{count}', '1'),
    ].join(' '));
    expect(message).not.toContain('{count}');
  });

  test.each(['localKbAddSubmitted', 'knowledgeDocParseSubmittedMany'])(
    'uses actual count and preserves contextual copy for %s',
    (key) => {
      expect(knowledgeAuditSubmitMessage({ batchId: 'batch-1', jobIds: ['job-1'], skippedCount: 2 }, t, key, true))
        .toBe(`${t(key).replace('{count}', '1')} ${t('knowledgeAuditSkippedUnchanged').replace('{count}', '2')}`);
    },
  );

  test.each<LanguageType>(['zh', 'en'])('auto conflict check off or unset reports a direct add without the check wording in %s', (language) => {
    i18nService.setLanguage(language, { persist: false });
    const result = { batchId: 'batch-1', jobIds: ['job-1', 'job-2'], skippedCount: 3 };
    for (const autoConflictCheck of [false, undefined]) {
      const message = knowledgeAuditSubmitMessage(result, t, 'localKbAddSubmitted', autoConflictCheck);
      expect(message).toBe(t('knowledgeAuditAddedDirect').replace('{count}', '2'));
      expect(message).not.toContain('{count}');
      // 关闭/未配置时不再出现「做冲突检查」或「已跳过已入库且内容未变」这类检测口径的计数。
      expect(message).not.toBe(t('localKbAddSubmitted').replace('{count}', '2'));
      expect(message).not.toContain(t('knowledgeAuditSkippedUnchanged').replace('{count}', '3'));
    }
  });

  test.each<LanguageType>(['zh', 'en'])('auto conflict check explicitly on reports the audit wording in %s', (language) => {
    i18nService.setLanguage(language, { persist: false });
    const result = { batchId: 'batch-1', jobIds: ['job-1', 'job-2'], skippedCount: 3 };
    const message = knowledgeAuditSubmitMessage(result, t, 'localKbAddSubmitted', true);
    expect(message).toBe([
      t('localKbAddSubmitted').replace('{count}', '2'),
      t('knowledgeAuditSkippedUnchanged').replace('{count}', '3'),
    ].join(' '));
    expect(message).not.toContain(t('knowledgeAuditAddedDirect').replace('{count}', '2'));
  });

  test('auto conflict check off stays silent when nothing was queued', () => {
    expect(
      knowledgeAuditSubmitMessage({ batchId: '', jobIds: [], skippedCount: 4 }, t, 'knowledgeAuditSubmitted', false),
    ).toBe('');
  });

  test('unsupported-only submissions are successful but silent', () => {
    expect(knowledgeAuditSubmitMessage({ batchId: '', jobIds: [], ignoredCount: 3 }, t, 'knowledgeAuditSubmitted', true)).toBe('');
  });

  test('mixed submissions report only submitted and unchanged files, not unsupported formats', () => {
    expect(knowledgeAuditSubmitMessage({ batchId: 'batch', jobIds: ['job'], ignoredCount: 2 }, t, 'knowledgeAuditSubmitted', true))
      .toBe(t('knowledgeAuditSubmitted').replace('{count}', '1'));
    expect(knowledgeAuditSubmitMessage({ batchId: '', jobIds: [], skippedCount: 1, ignoredCount: 2 }, t, 'knowledgeAuditSubmitted', true))
      .toBe(t('knowledgeAuditSkippedUnchanged').replace('{count}', '1'));
  });

  test('supports legacy responses without skippedCount', () => {
    expect(knowledgeAuditSubmitMessage({ batchId: 'batch-1', jobIds: ['job-1'] }, t, 'knowledgeAuditSubmitted', true))
      .toBe(t('knowledgeAuditSubmitted').replace('{count}', '1'));
  });

  test.each<LanguageType>(['zh', 'en'])('surfaces the oversized count in %s', (language) => {
    i18nService.setLanguage(language, { persist: false });
    const result = { batchId: 'batch-1', jobIds: ['job-1'], skippedCount: 1, oversizedCount: 2 };
    const message = knowledgeAuditSubmitMessage(result, t, 'knowledgeAuditSubmitted', true);
    expect(message).toBe([
      t('knowledgeAuditSubmitted').replace('{count}', '1'),
      t('knowledgeAuditSkippedUnchanged').replace('{count}', '1'),
      t('knowledgeAuditSkippedOversized').replace('{count}', '2'),
    ].join(' '));
    expect(message).not.toContain('{count}');
  });

  test.each<LanguageType>(['zh', 'en'])('reports oversized files alone when nothing was queued in %s', (language) => {
    i18nService.setLanguage(language, { persist: false });
    expect(knowledgeAuditSubmitMessage({ batchId: '', jobIds: [], oversizedCount: 3 }, t, 'knowledgeAuditSubmitted', true))
      .toBe(t('knowledgeAuditSkippedOversized').replace('{count}', '3'));
  });

  test.each<LanguageType>(['zh', 'en'])('surfaces the oversized count when auto conflict check is off in %s', (language) => {
    i18nService.setLanguage(language, { persist: false });
    const result = { batchId: 'batch-1', jobIds: ['job-1', 'job-2'], oversizedCount: 1 };
    const message = knowledgeAuditSubmitMessage(result, t, 'knowledgeAuditSubmitted', false);
    expect(message).toBe([
      t('knowledgeAuditAddedDirect').replace('{count}', '2'),
      t('knowledgeAuditSkippedOversized').replace('{count}', '1'),
    ].join(' '));
    expect(message).not.toContain('{count}');
    expect(message).not.toContain(t('knowledgeAuditSkippedUnchanged').replace('{count}', '1'));
  });

  test.each<KnowledgeAuditSubmitBatchResponse | undefined>([
    undefined,
    { batchId: '', jobIds: [] },
    { batchId: '', jobIds: [], skippedCount: 0 },
    { batchId: 'batch-1', jobIds: [], skippedCount: 0 },
  ])('leaves empty unsuccessful responses to the caller error message: %j', (result) => {
    expect(knowledgeAuditSubmitMessage(result, t, 'knowledgeAuditSubmitted', true)).toBeNull();
  });
});
