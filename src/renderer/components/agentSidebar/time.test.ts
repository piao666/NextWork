import { afterEach, expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import { formatAgentTaskRelativeTime } from './time';

const now = 1_700_000_000_000;

afterEach(() => {
  vi.restoreAllMocks();
  i18nService.setLanguage('zh', { persist: false });
});

test('formatAgentTaskRelativeTime uses Chinese compact minute hour and day units', () => {
  i18nService.setLanguage('zh', { persist: false });
  vi.spyOn(Date, 'now').mockReturnValue(now);

  expect(formatAgentTaskRelativeTime(now - 30 * 1000).compact).toBe('刚刚');
  expect(formatAgentTaskRelativeTime(now - 4 * 60000).compact).toBe('4分钟前');
  expect(formatAgentTaskRelativeTime(now - 60 * 60000).compact).toBe('60分钟前');
  expect(formatAgentTaskRelativeTime(now - 61 * 60000).compact).toBe('1小时前');
  expect(formatAgentTaskRelativeTime(now - 10 * 3600000).compact).toBe('10小时前');
  expect(formatAgentTaskRelativeTime(now - 25 * 3600000).compact).toBe('1天前');
});

test('formatAgentTaskRelativeTime uses English compact minute hour and day units', () => {
  i18nService.setLanguage('en', { persist: false });
  vi.spyOn(Date, 'now').mockReturnValue(now);

  expect(formatAgentTaskRelativeTime(now - 30 * 1000).compact).toBe('Just now');
  expect(formatAgentTaskRelativeTime(now - 4 * 60000).compact).toBe('4m ago');
  expect(formatAgentTaskRelativeTime(now - 60 * 60000).compact).toBe('60m ago');
  expect(formatAgentTaskRelativeTime(now - 61 * 60000).compact).toBe('1h ago');
  expect(formatAgentTaskRelativeTime(now - 10 * 3600000).compact).toBe('10h ago');
  expect(formatAgentTaskRelativeTime(now - 25 * 3600000).compact).toBe('1d ago');
});

test('formatAgentTaskRelativeTime switches to week month and year units', () => {
  i18nService.setLanguage('zh', { persist: false });
  vi.spyOn(Date, 'now').mockReturnValue(now);

  expect(formatAgentTaskRelativeTime(now - 7 * 86400000).compact).toBe('1周前');
  expect(formatAgentTaskRelativeTime(now - 30 * 86400000).compact).toBe('1月前');
  expect(formatAgentTaskRelativeTime(now - 360 * 86400000).compact).toBe('1年前');
});
