import { afterAll, describe, expect, test } from 'vitest';

import { i18nService } from './i18n';

const originalLanguage = i18nService.getLanguage();

afterAll(() => {
  i18nService.setLanguage(originalLanguage, { persist: false });
});

// SubagentPanelContent 的分组标题直接拿这几个 key 当文案。它们一旦缺失，
// `t()` 会回落成 key 原文，界面上就裸出一行英文 `subagentPanelFailed` ——
// 2026-10-28 现场截图正是如此（`subagentPanelCompleted` 当时也缺）。
describe('Subagent panel section titles', () => {
  test('has Chinese section titles', () => {
    i18nService.setLanguage('zh', { persist: false });

    expect(i18nService.t('subagentPanelRunning')).toBe('进行中');
    expect(i18nService.t('subagentPanelCompleted')).toBe('已完成');
    expect(i18nService.t('subagentPanelFailed')).toBe('失败');
  });

  test('has English section titles', () => {
    i18nService.setLanguage('en', { persist: false });

    expect(i18nService.t('subagentPanelRunning')).toBe('Running');
    expect(i18nService.t('subagentPanelCompleted')).toBe('Completed');
    expect(i18nService.t('subagentPanelFailed')).toBe('Failed');
  });
});
