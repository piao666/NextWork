import { readFileSync } from 'node:fs';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import AccountSecuritySettings from './AccountSecuritySettings';
import AccountSecuritySuccessToast from './AccountSecuritySuccessToast';

const feedback = vi.hoisted(() => ({ error: null as string | null }));

vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) => actual.useState(initial === null ? feedback.error : initial),
  };
});
vi.mock('../../services/auth', () => ({ authService: { updateOwnPassword: vi.fn() } }));

afterEach(() => {
  feedback.error = null;
  i18nService.setLanguage('zh', { persist: false });
});

describe('account security feedback layout', () => {
  test.each([null, '新密码不可与当前密码相同'])('adapts form colors without replacing the light design: %s', error => {
    feedback.error = error;
    const html = renderToStaticMarkup(createElement(AccountSecuritySettings, {
      onClose: () => {}, onSuccess: () => {},
    }));
    const fields = html.match(/<input[^>]+>/g) ?? [];
    expect(fields).toHaveLength(3);
    for (const field of fields) {
      expect(field).toContain('bg-white');
      expect(field).toContain('text-[#2B2B2B]');
      expect(field).toContain('dark:bg-surface dark:text-foreground dark:placeholder:text-secondary');
      expect(field).toContain(error
        ? 'dark:border-red-400 dark:focus:border-red-400'
        : 'dark:border-border dark:focus:border-blue-400 dark:focus:ring-blue-400/20');
    }
    expect(html.match(/<label[^>]+dark:text-foreground/g)).toHaveLength(3);
    expect(html).toContain('dark:bg-surface-raised');
    expect(html).toContain('dark:border-blue-400 dark:text-blue-400');
    expect(html).toContain('dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary-hover');
    if (error) expect(html).toContain('text-[#F00E0E] dark:text-red-400');
  });

  test('adds exactly 32px for an inline error and highlights all three fields', () => {
    feedback.error = '新密码不可与当前密码相同';
    const html = renderToStaticMarkup(
      createElement(AccountSecuritySettings, {
        onClose: () => {},
        onSuccess: () => {},
      }),
    );
    expect(html).toContain('pb-[24px] h-[336px]');
    expect(html).not.toContain('h-[304px]');
    expect(html.match(/aria-invalid="true"/g)).toHaveLength(3);
    expect(html.match(/border-\[#F00E0E\] focus:border-\[#F00E0E\] focus:ring-0/g)).toHaveLength(3);
    expect(html).toContain('mt-[8px] h-[24px] truncate text-[12px] leading-[24px] text-[#F00E0E]');
    expect(html).toMatch(
      /<\/label><\/div><p id="account-password-error"[^>]*>新密码不可与当前密码相同<\/p><\/div><p id="account-password-hint"/,
    );
    expect(html).not.toContain('account-password-strength');
  });

  test('keeps long backend errors inside the single-line error box and exposes their full text', () => {
    feedback.error = '<script>not executable</script>'.repeat(20);
    const html = renderToStaticMarkup(
      createElement(AccountSecuritySettings, {
        onClose: () => {},
        onSuccess: () => {},
      }),
    );
    expect(html).not.toContain('<script>');
    expect(html).toContain('title="&lt;script&gt;');
    expect(html).toContain('h-[24px] truncate');
  });

  test('renders the success notice above the right workspace without changing the global toast', () => {
    const html = renderToStaticMarkup(
      createElement(AccountSecuritySuccessToast, {
        message: i18nService.t('enterpriseAuthPasswordUpdatedNotice'),
        onClose: () => {},
      }),
    );
    expect(html).toContain('absolute inset-x-0 top-[20px]');
    expect(html).toContain('h-[56px] w-[392px] max-w-full');
    expect(html).toContain('gap-[12px] rounded-[16px] bg-white');
    expect(html).toContain('shadow-[0px_0px_10px_0px_rgba(0,0,0,0.08)]');
    expect(html).toContain('h-[20px] w-[20px]');
    expect(html).toContain('bg-[#06BC64]');
    expect(html).toContain('src="/new/baocun.svg"');
    expect(html).toContain('h-[8.4px] w-[11.7px]');
    expect(readFileSync('public/new/baocun.svg', 'utf8')).toContain('fill="#FFFFFF"');
    expect(html).toContain('text-center text-[16px] font-normal leading-[24px] text-[#181818]');
    expect(html).toContain('role="status"');
    expect(html).toContain('dark:bg-surface-raised dark:shadow-elevated dark:ring-1 dark:ring-border');
    expect(html).toContain('text-[#181818] dark:text-foreground');
    expect(html).toContain('密码已更新，新密码立即生效、旧密码作废！');
    const app = readFileSync('src/renderer/App.tsx', 'utf8');
    expect(app).toMatch(
      /className="relative h-full min-h-0 rounded-xl[^>]*>[\s\S]*?<AccountSecuritySuccessToast/,
    );
    expect(app).toContain('onAccountSecuritySuccess={setAccountSecuritySuccessMessage}');
    const page = readFileSync(
      'src/renderer/components/settings/AccountSecuritySettings.tsx',
      'utf8',
    );
    expect(page).toContain("onSuccess(i18nService.t('enterpriseAuthPasswordUpdatedNotice'))");
    expect(page).toContain('onClose();');
  });
});
