import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

const settings = readFileSync('src/renderer/components/Settings.tsx', 'utf8');
const sidebar = readFileSync('src/renderer/components/Sidebar.tsx', 'utf8');
const app = readFileSync('src/renderer/App.tsx', 'utf8');

describe('account security settings entry', () => {
  test('lives in its own settings page between shortcuts and about rather than general', () => {
    const general = settings.split("case 'general':")[1].split("case '")[0];
    expect(general).not.toContain('enterpriseAuthAccountSecurity');
    expect(settings).not.toContain('onShowAccountSecurity');
    const tabs = settings.split('const allTabs = [')[1].split('];')[0];
    expect(tabs.indexOf("key: 'shortcuts'")).toBeLessThan(tabs.indexOf('key: SettingsTab.AccountSecurity'));
    expect(tabs.indexOf('key: SettingsTab.AccountSecurity')).toBeLessThan(tabs.indexOf("key: 'about'"));
    expect(tabs).toContain("label: i18nService.t('enterpriseAuthAccountSecurity')");
    expect(tabs).toContain('new/NW_icon_safe.svg');
    expect(tabs).toContain('block h-5 w-5 bg-current');
    expect(tabs.match(/center \/ 16px 16px no-repeat/g)).toHaveLength(2);
    expect(tabs).not.toContain('<LockClosedIcon');
    expect(settings).toContain('activeTab === SettingsTab.AccountSecurity && accountSecurityUserKey ? (');
    expect(settings).toContain('<AccountSecuritySettings');
  });

  test('does not add an account-security item to the existing sidebar user menu', () => {
    expect(sidebar).not.toContain('onShowAccountSecurity');
    expect(sidebar).not.toContain('enterpriseAuthAccountSecurity');
    expect(sidebar).not.toContain('ShieldCheckIcon');
    expect(sidebar).toContain('updates.computeBalance = balanceResult.balance');
    expect(sidebar).toContain('updates.paymentConfig = paymentConfig');
    expect(sidebar).toContain('dispatch(updateUserInfo(updates))');
    expect(sidebar).toContain('currentUser.token !== userInfo.token');
  });

  test('only enables the page for enterprise login and resets its fields when the account changes', () => {
    expect(app).toContain('accountSecurityUserKey={isCustomLoggedIn && !showLoginView ? `${enterpriseLoginUser?.id}:${enterpriseLoginUser?.deptId}` : undefined}');
    expect(app).toContain('onAccountSecuritySuccess={setAccountSecuritySuccessMessage}');
    expect(app).not.toContain('AccountSecurityDialog');
    expect(settings).toContain('key={accountSecurityUserKey}');
    expect(settings).toContain('...(accountSecurityUserKey ? [{ key: SettingsTab.AccountSecurity');
    expect(settings).toContain('if (!accountSecurityUserKey && activeTab === SettingsTab.AccountSecurity)');
  });

  test('blocks navigation and closing while a password update is pending', () => {
    const tabChange = settings.split('const handleTabChange =')[1].split('const guardedClose =')[0];
    const close = settings.split('const guardedClose =')[1].split('const shortcutCommandMap =')[0];
    expect(tabChange).toContain('if (accountSecuritySubmittingRef.current) return;');
    expect(close).toContain('if (accountSecuritySubmittingRef.current) return;');
    expect(settings).toContain('onSubmittingChange={handleAccountSecuritySubmittingChange}');
  });
});
