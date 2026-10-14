import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

const settings = readFileSync('src/renderer/components/Settings.tsx', 'utf8');
const sidebar = readFileSync('src/renderer/components/Sidebar.tsx', 'utf8');
const app = readFileSync('src/renderer/App.tsx', 'utf8');

describe('account security settings entry', () => {
  test('lives in general settings and uses the existing settings group and row components', () => {
    const general = settings.split("case 'general':")[1].split("case '")[0];
    expect(general).toContain('{onShowAccountSecurity && (');
    expect(general).toContain("<SettingsGroup title={i18nService.t('enterpriseAuthAccountSecurity')}>");
    expect(general).toContain('<SettingsRow>');
    expect(general).toContain('onClick={onShowAccountSecurity}');
    expect(general).toContain("i18nService.t('enterpriseAuthChangePassword')");
  });

  test('does not add an account-security item to the existing sidebar user menu', () => {
    expect(sidebar).not.toContain('onShowAccountSecurity');
    expect(sidebar).not.toContain('enterpriseAuthAccountSecurity');
    expect(sidebar).not.toContain('ShieldCheckIcon');
    expect(sidebar).toContain('dispatch(updateUserInfo({ computeBalance: balanceResult.balance }))');
  });

  test('only enables the settings entry for enterprise login and keeps the account-bound dialog', () => {
    expect(app).toContain('onShowAccountSecurity={isCustomLoggedIn ? () => setShowAccountSecurity(true) : undefined}');
    expect(app).toContain('{showAccountSecurity && isCustomLoggedIn && !showLoginView && (');
    expect(app).toContain('key={`${enterpriseLoginUser?.id}:${enterpriseLoginUser?.deptId}`}');
  });
});
