import { configureStore } from '@reduxjs/toolkit';
import { EnterpriseLoginMethod } from '@shared/auth/enterpriseAuth';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { i18nService, type LanguageType } from '../../services/i18n';
import loginReducer from '../../store/slices/loginSlice';
import AccountSecurityDialog from '../account/AccountSecurityDialog';
import LoginView from './LoginView';
import PasswordLoginForm from './PasswordLoginForm';

vi.mock('../../services/auth', () => ({ authService: { isValidPhone: () => false } }));
vi.mock('../../services/config', () => ({ configService: { getConfig: () => ({}) } }));
vi.mock('./DocumentModal', () => ({ default: () => null }));

afterEach(() => {
  i18nService.setLanguage('zh', { persist: false });
});

const renderLogin = (error: string | null = null) => {
  const store = configureStore({
    reducer: { login: loginReducer },
    preloadedState: { login: { isLoggedIn: false, isLoading: false, userInfo: null, error, countdown: 0 } },
  });
  return renderToStaticMarkup(createElement(Provider, {
    store,
    children: createElement(LoginView, { isSidebarCollapsed: false, onToggleSidebar: () => {}, onBack: () => {} }),
  }));
};

describe('enterprise authentication UI structure', () => {
  test('preserves the original two-column login artwork, dimensions and input styling', () => {
    const html = renderLogin();
    expect(html).toContain('secondaryhomeicon-white.png');
    expect(html).toContain('loginbottom.png');
    expect(html).toContain('width:900px;height:540px');
    expect(html).toContain('width:480px;height:540px');
    expect(html).toContain('width:420px;height:540px;padding:48px 40px');
    expect(html).toContain('focus:ring-primary/50');
    expect(html).toContain('border-l border-border-subtle');
    expect(html).toContain(i18nService.t('enterpriseAuthWorkspaceTitle'));
    expect(html).toContain(i18nService.t('enterpriseAuthWorkspacePrivacy'));
    expect(html).toContain(i18nService.t('enterpriseAuthWorkspaceTagline'));
    expect(html).toContain(i18nService.t('enterpriseAuthWelcome'));
    expect(html).not.toContain('max-w-[480px]');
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
  });

  test('renders backend messages as text in an alert without rewriting them', () => {
    const html = renderLogin('后端消息 <script>not executable</script>');
    expect(html).toContain('role="alert"');
    expect(html).toContain('后端消息 &lt;script&gt;not executable&lt;/script&gt;');
    expect(html).not.toContain('<script>');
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

  test('password login uses the original input and button style with terms before submit', () => {
    const html = renderToStaticMarkup(createElement(PasswordLoginForm, {
      isLoading: false, error: null, onError: () => {}, onSubmit: async () => {},
      children: createElement('div', { id: 'shared-login-terms' }, 'Terms'),
    }));
    expect(html).toContain('focus:ring-primary/50');
    expect(html).toContain('background-color:var(--lobster-primary-hover)');
    expect(html).toContain(i18nService.t('enterpriseAuthLoginButton'));
    expect(html.indexOf('shared-login-terms')).toBeLessThan(html.indexOf('type="submit"'));
  });

  test('password settings only asks for old, new and confirmed passwords', () => {
    const html = renderToStaticMarkup(createElement(AccountSecurityDialog, { onClose: () => {}, onSuccess: () => {} }));
    expect(html.match(/type="password"/g)).toHaveLength(3);
    expect(html).toContain('id="account-current-password"');
    expect(html).toContain('id="account-new-password"');
    expect(html).toContain('id="account-confirm-password"');
    expect(html).toContain('id="account-password-strength"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).not.toContain('验证码');
    expect(html).not.toContain('one-time-code');
  });

  test.each<LanguageType>(['zh', 'en'])('all new forms have translations in %s', language => {
    i18nService.setLanguage(language, { persist: false });
    const markup = [
      renderLogin(),
      renderToStaticMarkup(createElement(PasswordLoginForm, {
        isLoading: false, error: null, onError: () => {}, onSubmit: async () => {},
      })),
      renderToStaticMarkup(createElement(AccountSecurityDialog, { onClose: () => {}, onSuccess: () => {} })),
    ].join('');
    expect(markup).not.toContain('enterpriseAuth');
    expect(markup).toContain(i18nService.t('enterpriseAuthWorkspaceTitle'));
    expect(markup).toContain(i18nService.t('enterpriseAuthWorkspacePrivacy'));
    expect(markup).toContain(i18nService.t('enterpriseAuthWorkspaceTagline'));
    expect(markup).toContain(i18nService.t('enterpriseAuthPasswordRules'));
  });
});
