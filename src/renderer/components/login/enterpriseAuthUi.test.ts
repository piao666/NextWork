import { readFileSync } from 'node:fs';

import { configureStore } from '@reduxjs/toolkit';
import { EnterpriseLoginMethod } from '@shared/auth/enterpriseAuth';
import postcss from 'postcss';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { i18nService, type LanguageType } from '../../services/i18n';
import loginReducer from '../../store/slices/loginSlice';
import AccountSecuritySettings from '../settings/AccountSecuritySettings';
import LoginView from './LoginView';
import PasswordLoginForm from './PasswordLoginForm';

vi.mock('../../services/auth', () => ({ authService: { isValidPhone: () => false } }));
vi.mock('../../services/config', () => ({ configService: { getConfig: () => ({}) } }));
vi.mock('./DocumentModal', () => ({ default: () => null }));

afterEach(() => {
  i18nService.setLanguage('zh', { persist: false });
});

const renderLogin = (error: string | null = null, logoutNotice: string | null = null) => {
  const store = configureStore({
    reducer: { login: loginReducer },
    preloadedState: { login: { isLoggedIn: false, isLoading: false, userInfo: null, error, logoutNotice, countdown: 0 } },
  });
  return renderToStaticMarkup(createElement(Provider, {
    store,
    children: createElement(LoginView, { isSidebarCollapsed: false, onToggleSidebar: () => {}, onBack: () => {} }),
  }));
};

describe('enterprise authentication UI structure', () => {
  test('scopes login theme overrides to dark mode and uses existing logo assets', () => {
    const html = renderLogin();
    expect(html).toContain('secondaryhomeicon-white.png" class="block dark:hidden"');
    expect(html).toContain('secondaryhomeicon-black.png" alt="NextWork" class="hidden dark:block"');
    const appearance = postcss.parse(readFileSync('src/renderer/components/login/loginAppearance.css', 'utf8'));
    appearance.walkRules(rule => {
      expect(rule.selector.startsWith('.dark .enterprise-login')).toBe(true);
    });
    const properties: Record<string, string> = {};
    appearance.walkRules('.dark .enterprise-login', rule => {
      rule.walkDecls(declaration => { properties[declaration.prop] = declaration.value; });
    });
    expect(properties).toMatchObject({
      '--login-panel-surface': 'var(--lobster-surface)',
      '--login-card-hover': 'var(--lobster-surface-raised)',
      '--login-role-text': 'var(--lobster-text-secondary)',
      '--login-brand-background': 'linear-gradient(180deg, var(--lobster-surface) 0%, var(--lobster-surface-raised) 100%)',
    });
  });

  test('shows an account-disabled notice independently of form errors', () => {
    const notice = i18nService.t('enterpriseAuthAccountDisabled');
    const html = renderLogin('Sign-in rejected', notice);
    expect(html).toContain(notice);
    expect(html).toContain('role="alert"');
    expect(html).toContain('Sign-in rejected');
    expect(renderLogin()).not.toContain(notice);
  });

  test('preserves the original two-column login artwork, dimensions and input styling', () => {
    const html = renderLogin();
    expect(html).toContain('secondaryhomeicon-white.png');
    expect(html).toContain('loginbottom.png');
    expect(html).toContain('width:900px;height:540px');
    expect(html).toContain('width:480px;height:540px');
    expect(html).toContain('width:420px;height:540px;padding:40px 39px 40px 40px');
    expect(html).toContain('focus:ring-primary/50');
    expect(html).toContain('border-l border-border-subtle');
    expect(html).toContain(i18nService.t('enterpriseAuthWorkspaceTitle'));
    expect(html).toContain(i18nService.t('enterpriseAuthWorkspacePrivacy'));
    expect(html).toContain(i18nService.t('enterpriseAuthWorkspaceTagline'));
    expect(html).toContain(i18nService.t('enterpriseAuthWelcome'));
    expect(html).not.toContain('max-w-[480px]');
  });

  test('places the 340 by 48 tabs below registration with the specified widths and colors', () => {
    const html = renderLogin();
    const tabs = html.match(/<div role="tablist"[^>]*>/)?.[0] ?? '';
    const smsTab = html.match(new RegExp(`<button[^>]*id="enterprise-login-tab-${EnterpriseLoginMethod.Sms}"[^>]*>`))?.[0] ?? '';
    const passwordTab = html.match(new RegExp(`<button[^>]*id="enterprise-login-tab-${EnterpriseLoginMethod.Password}"[^>]*>`))?.[0] ?? '';
    for (const className of ['h-[48px]', 'w-[340px]', 'gap-[32px]', 'border-b', 'border-solid', 'border-[#EBEBEB]']) expect(tabs).toContain(className);
    expect(smsTab).toContain('width:70px');
    expect(passwordTab).toContain('width:56px');
    for (const tab of [smsTab, passwordTab]) {
      for (const className of ['h-[48px]', 'py-[12px]', 'px-0', 'text-[14px]', 'font-medium', 'border-b-2']) expect(tab).toContain(className);
    }
    expect(smsTab).toContain('border-[#294AFB] text-[#294AFB]');
    expect(passwordTab).toContain('text-[#585858]');
    expect(html.indexOf(i18nService.t('enterpriseAuthRegister'))).toBeLessThan(html.indexOf('role="tablist"'));
    expect(html.indexOf('role="tablist"')).toBeLessThan(html.indexOf('id="enterprise-login-phone"'));
    expect(html).toContain('账号登录');
  });

  test('uses the design spacing and placeholder-only fields without removing accessible labels', () => {
    const html = renderLogin();
    expect(html).toContain('margin-top:12px');
    expect(html).toContain('class="mb-[28px]"');
    expect(html).toMatch(/role="tabpanel"[^>]*class="flex flex-1 flex-col mt-\[28px\]"/);
    expect(html).toContain('class="mt-[24px]"');
    expect(html).toContain('class="mt-auto pt-[24px]"');
    expect(html).toContain('class="mt-auto pb-[22px]"');
    expect(html).toMatch(/class="mt-\[28px\]"><button type="submit"/);
    expect(html).toContain('class="flex min-h-full w-[340px] shrink-0 flex-col"');
    expect(html).toContain('class="mt-[28px] flex h-[24px] shrink-0 items-center gap-3"');
    expect(html).toContain('for="enterprise-login-phone" class="sr-only"');
    expect(html).toContain('for="enterprise-login-code" class="sr-only"');
    expect(html).toContain('block h-[44px] w-full');
    expect(html.indexOf('id="enterprise-login-terms"')).toBeLessThan(html.indexOf('type="submit"'));
  });

  test('starts on SMS login with both tabs and no password recovery entry', () => {
    const html = renderLogin();
    expect(html).toContain(`id="enterprise-login-tab-${EnterpriseLoginMethod.Sms}" type="button" role="tab" aria-selected="true"`);
    expect(html).toContain(`id="enterprise-login-tab-${EnterpriseLoginMethod.Password}"`);
    expect(html).toContain('id="enterprise-login-phone"');
    expect(html).toContain('id="enterprise-login-code"');
    expect(html).not.toContain('id="enterprise-login-password"');
    expect(html).not.toContain('忘记密码');
    expect(html).not.toContain('找回密码');
    expect(html).toContain('id="enterprise-login-terms"');
    expect(html).toContain(i18nService.t('enterpriseAuthUserAgreement'));
    expect(html).toContain(i18nService.t('enterpriseAuthPrivacyPolicy'));
  });

  test('uses the requested separate backgrounds for the artwork and login panels', () => {
    const html = renderLogin();
    expect(html).toContain('background:var(--login-brand-background, linear-gradient(180deg, #f3f3fd00 0%, #f3f3fd 100%))');
    expect(html).toContain('background-color:var(--login-panel-surface, #FFFFFF)');
    expect(html).not.toContain('bg-gradient-to-br from-surface-raised/30 to-surface');
  });

  test('password login shows an administrator hint rather than a hidden agreement requirement', () => {
    const html = renderToStaticMarkup(createElement(PasswordLoginForm, {
      isLoading: false, error: null, onError: () => {}, onSubmit: async () => {},
    }));
    expect(html).toContain('placeholder="请输入账号"');
    expect(html).toContain('placeholder="请输入密码"');
    expect(html).toContain('忘记密码请联系管理员！');
    expect(html).toContain('mt-auto pb-[22px] pt-[24px]');
    expect(html).toContain('ml-auto shrink-0 text-right text-[12px] text-[#2B2B2B] dark:text-secondary leading-[18px]');
    expect(html).not.toContain('border-[#F00E0E]');
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain(i18nService.t('enterpriseAuthUserAgreement'));
    expect(html).not.toContain(i18nService.t('enterpriseAuthPrivacyPolicy'));
    const source = readFileSync('src/renderer/components/login/LoginView.tsx', 'utf8');
    const passwordHandler = source.split('const handlePasswordLogin =')[1].split('const backToLogin =')[0];
    expect(passwordHandler).not.toContain('agreedToTerms');
    expect(source.match(/<PasswordLoginForm[\s\S]*?<\/PasswordLoginForm>/)?.[0]).toContain('{loginError}');
    expect(source.match(/<PasswordLoginForm[\s\S]*?<\/PasswordLoginForm>/)?.[0]).not.toContain('{feedbackAndTerms}');
  });

  test('renders backend messages as text in an alert without rewriting them', () => {
    const html = renderLogin('后端消息 <script>not executable</script>');
    expect(html).toContain('role="alert"');
    expect(html).toContain('后端消息 &lt;script&gt;not executable&lt;/script&gt;');
    expect(html).not.toContain('<script>');
  });

  test('uses 12px above and 4px below the 24px SMS error while preserving normal spacing', () => {
    const message = '登录失败，账号密码不正确'.repeat(20);
    const html = renderLogin(message);
    const alert = html.match(/<div id="enterprise-login-error"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? '';
    expect(alert).toContain('h-[24px]');
    expect(alert).toContain('text-[12px] leading-[24px] text-[#F00E0E]');
    expect(alert).not.toContain('bg-red');
    expect(alert).not.toContain('<svg');
    expect(alert).not.toContain('absolute');
    expect(alert).not.toContain('h-[20px]');
    expect(alert).toContain('min-w-0 flex-1 truncate');
    expect(alert).toContain(`title="${message}"`);
    expect(html).toContain('aria-describedby="enterprise-login-error"');
    expect(html).toContain('class="mt-auto pb-[22px]"');
    expect(html).toContain('class="mt-[28px] flex h-[24px] shrink-0 items-center gap-3"');
    expect(html).toContain('class="mb-[28px]"');
    expect(html).toContain('class="flex flex-1 flex-col mt-[28px]"');
    expect(html).toContain('class="mt-[24px]"');
    expect(html.indexOf('id="enterprise-login-code"')).toBeLessThan(html.indexOf('id="enterprise-login-error"'));
    expect(html.indexOf('id="enterprise-login-error"')).toBeLessThan(html.indexOf('id="enterprise-login-terms"'));
    expect(html).toMatch(/class="mt-\[12px\]"><button type="submit"/);
    expect(html).toContain('height:540px;padding:40px 39px 40px 40px');
    expect(renderLogin()).toContain('class="mb-[28px]"');
    expect(renderLogin()).toContain('class="flex flex-1 flex-col mt-[28px]"');
    expect(html).toContain(`<div class="mt-auto pt-[12px]"><div class="pb-[4px]">${alert}</div><div class="mt-auto pb-[22px]"`);
    expect(html.replace(`<div class="pb-[4px]">${alert}</div>`, '').replace('class="mt-auto pt-[12px]"', 'class="mt-auto pt-[24px]"').replace('class="mt-[12px]"><button type="submit"', 'class="mt-[28px]"><button type="submit"').replace(' aria-invalid="true" aria-describedby="enterprise-login-error"', ' aria-invalid="false"')).toBe(renderLogin());
  });

  test('places password feedback beside the right-aligned administrator hint and highlights both inputs', () => {
    const feedback = createElement('div', { id: 'enterprise-login-error', role: 'alert' }, 'Login failed');
    const html = renderToStaticMarkup(createElement(PasswordLoginForm, {
      isLoading: false, error: 'Login failed', onError: () => {}, onSubmit: async () => {}, children: feedback,
    }));
    expect(html).toMatch(/class="flex min-w-0 items-center justify-between gap-2 h-\[24px\]"><div id="enterprise-login-error"[^>]*>Login failed<\/div><p class="ml-auto shrink-0 text-right/);
    expect(html).toContain('class="mt-[24px]"');
    expect(html.match(/aria-describedby="enterprise-login-error"/g)).toHaveLength(2);
    expect(html.match(/aria-invalid="true"/g)).toHaveLength(2);
    expect(html.match(/border-\[#F00E0E\] focus:border-\[#F00E0E\] focus:ring-0/g)).toHaveLength(2);
    expect(html).not.toContain('dark:border-border');
    expect(html).toContain('pt-[18px]');
    expect(html).toContain('mt-auto pb-[22px]');
    expect(html).toMatch(/class="mt-\[28px\]"><button type="submit"/);
  });

  test('password login is not blocked by an SMS code or new-password length rule', () => {
    const html = renderToStaticMarkup(createElement(PasswordLoginForm, {
      isLoading: false, error: null, onError: () => {}, onSubmit: async () => {},
    }));
    expect(html).toContain('autoComplete="username"');
    expect(html).toContain('type="password"');
    expect(html).toContain('autoComplete="current-password"');
    expect(html).not.toContain(' disabled=""');
    expect(html).not.toContain('minLength');
    expect(html).not.toContain('验证码');
  });

  test('disables both password-login inputs and submit during a request', () => {
    const html = renderToStaticMarkup(createElement(PasswordLoginForm, {
      isLoading: true, error: null, onError: () => {}, onSubmit: async () => {},
    }));
    expect(html.match(/ disabled=""/g)).toHaveLength(3);
  });

  test('password login preserves input and button styling with feedback and help before submit', () => {
    const html = renderToStaticMarkup(createElement(PasswordLoginForm, {
      isLoading: false, error: null, onError: () => {}, onSubmit: async () => {},
      children: createElement('div', { id: 'login-feedback' }, 'Error'),
    }));
    expect(html).toContain('focus:ring-primary/50');
    expect(html).toContain('background-color:var(--lobster-primary-hover)');
    expect(html).toContain('class="mt-[24px]"');
    expect(html).toMatch(/class="mt-\[28px\]"><button type="submit"/);
    expect(html).toContain('block h-[44px] w-full');
    expect(html).toContain('class="h-[48px] w-full');
    expect(html.match(/class="sr-only"/g)).toHaveLength(2);
    expect(html).toContain(i18nService.t('enterpriseAuthLoginButton'));
    expect(html.indexOf('login-feedback')).toBeLessThan(html.indexOf(i18nService.t('enterpriseAuthPasswordHelp')));
    expect(html.indexOf(i18nService.t('enterpriseAuthPasswordHelp'))).toBeLessThan(html.indexOf('type="submit"'));
  });

  test('password settings only asks for old, new and confirmed passwords', () => {
    const html = renderToStaticMarkup(createElement(AccountSecuritySettings, { onClose: () => {}, onSuccess: () => {} }));
    expect(html.match(/type="password"/g)).toHaveLength(3);
    expect(html).toContain('id="account-current-password"');
    expect(html).toContain('id="account-new-password"');
    expect(html).toContain('id="account-confirm-password"');
    expect(html).not.toContain('account-password-strength');
    expect(html).toContain('aria-labelledby="account-security-title"');
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('aria-modal="true"');
    expect(html).not.toContain('验证码');
    expect(html).not.toContain('one-time-code');
  });

  test('uses the account security page design with a separate fixed footer', () => {
    const html = renderToStaticMarkup(createElement(AccountSecuritySettings, { onClose: () => {}, onSuccess: () => {} }));
    expect(html).toContain('class="w-full min-w-0"');
    expect(html).not.toContain('w-[632px]');
    expect(html).not.toContain('w-[600px]');
    expect(html).toContain('h-[46px] w-fit min-w-[64px]');
    expect(html).toContain('border-b-2 border-solid border-[#294AFB] py-[12px] text-[16px] font-medium');
    expect(html).toContain('h-[304px]');
    expect(html).toContain('class="flex flex-col gap-[24px]"');
    expect(html).toContain('rounded-[16px] bg-[#F8F9FB] px-[16px] pt-[16px] pb-[24px]');
    expect(html).toContain('rounded-[16px] border border-[#EAEBEF]');
    expect(html.match(/text-\[14px\] leading-\[24px\] text-\[#2B2B2B\]/g)).toHaveLength(3);
    expect(html.match(/mt-\[8px\] block h-\[40px\] w-full rounded-\[8px\] border /g)).toHaveLength(3);
    expect(html).toContain('placeholder="请输入新密码 ≥8 位，含字母 + 数字"');
    expect(html).not.toContain('account-password-strength');
    expect(html).toContain('flex shrink-0 justify-end gap-3 px-6 pb-5 pt-3');
    expect(html).toContain('type="button"');
    expect(html).toContain('type="submit"');
    expect(html.match(/<form /g)).toHaveLength(1);
    expect(html).not.toContain('modal-backdrop');
  });

  test.each<LanguageType>(['zh', 'en'])('all new forms have translations in %s', language => {
    i18nService.setLanguage(language, { persist: false });
    const markup = [
      renderLogin(),
      renderToStaticMarkup(createElement(PasswordLoginForm, {
        isLoading: false, error: null, onError: () => {}, onSubmit: async () => {},
      })),
      renderToStaticMarkup(createElement(AccountSecuritySettings, { onClose: () => {}, onSuccess: () => {} })),
    ].join('');
    expect(markup).not.toContain('enterpriseAuth');
    expect(markup).toContain(i18nService.t('enterpriseAuthWorkspaceTitle'));
    expect(markup).toContain(i18nService.t('enterpriseAuthWorkspacePrivacy'));
    expect(markup).toContain(i18nService.t('enterpriseAuthWorkspaceTagline'));
    expect(markup).toContain(i18nService.t('enterpriseAuthPasswordRules'));
    expect(markup).toContain(i18nService.t('enterpriseAuthPasswordHelp'));
  });
});
