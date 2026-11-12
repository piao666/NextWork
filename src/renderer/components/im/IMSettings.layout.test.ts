import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

const source = readFileSync(new URL('./IMSettings.tsx', import.meta.url), 'utf8');
const settingsSource = readFileSync(new URL('../Settings.tsx', import.meta.url), 'utf8');
const styles = readFileSync(new URL('./IMSettings.css', import.meta.url), 'utf8');
const compactStyles = styles.slice(styles.indexOf('@container im-settings'));
const headerSource = source.slice(
  source.indexOf("{(activePlatform === 'weixin' || activePlatform === 'netease-bee') && ("),
  source.indexOf('{/* DingTalk Settings (multi-instance) */}'),
);
const connectivityButtonSource = source.slice(
  source.indexOf('const renderConnectivityTestButton ='),
  source.indexOf('useEffect(() => {', source.indexOf('const renderConnectivityTestButton =')),
);

describe('responsive IM settings layout', () => {
  test('uses the IM pane width to keep platform navigation beside the content', () => {
    expect(source).toContain("import './IMSettings.css'");
    expect(styles).toMatch(/\.im-settings-container\s*\{[^}]*container: im-settings \/ inline-size/);
    expect(styles).not.toMatch(/\.im-settings-layout\s*\{[^}]*container: im-settings \/ inline-size/);
    expect(source).toContain('className="im-settings-container h-full min-h-0 min-w-0"');
    expect(styles).toContain('grid-template-columns: 161px minmax(0, 1fr)');
    expect(styles).toContain('gap: 24px');
    expect(compactStyles).toContain('@container im-settings (max-width: 540px)');
    expect(compactStyles).toMatch(/\.im-settings-layout\s*\{[^}]*grid-template-columns: 44px minmax\(0, 1fr\)/);
    expect(compactStyles).toMatch(/\.im-settings-platform-list\s*\{[^}]*grid-column: 1;[^}]*grid-row: 1;[^}]*grid-template-columns: 44px/);
    expect(compactStyles).toMatch(/\.im-settings-content\s*\{[^}]*grid-column: 2;[^}]*grid-row: 1;/);
    expect(source).not.toContain('w-44 flex-shrink-0 space-y-1.5');
    expect(source).toContain('im-settings-content min-h-0 min-w-0');
    expect(styles).toMatch(/\.im-settings-content\s*\{[^}]*width: 100%;/);
    expect(styles).toMatch(/\.im-settings-account-card\s*\{[^}]*width: 100%;/);
    expect(compactStyles).toMatch(/\.im-settings-layout::after\s*\{[^}]*left: 56px;[^}]*width: 1px;[^}]*background: #eaebef;/);
  });

  test('wraps according to the settings pane width rather than the viewport', () => {
    expect(headerSource).toContain('className="im-settings-header flex flex-wrap items-center gap-3 border-b');
    expect(headerSource).not.toMatch(/(?:sm|md|lg|xl):flex-/);
    expect(styles).not.toContain('@media');
  });

  test('keeps the title and status together without breaking their text', () => {
    expect(headerSource).toContain('className="flex min-w-0 flex-wrap items-center gap-2"');
    expect(headerSource).toMatch(/<h3 className="shrink-0 whitespace-nowrap /);
    expect(headerSource).toMatch(/<div className={`inline-flex shrink-0 items-center gap-1\.5 whitespace-nowrap /);
    expect(headerSource).toContain('className="h-3 w-3 shrink-0 animate-spin"');
    expect(headerSource).toMatch(/<h3[\s\S]*?<\/h3>\s*<div[^>]*>[\s\S]*?getPlatformStatusLabel\(activePlatform\)[\s\S]*?<\/div>\s*<\/div>/);
  });

  test('wraps actions and bounds long scan labels to the pane width', () => {
    expect(headerSource).toContain('className="im-settings-header-controls ml-auto flex items-center"');
    expect(headerSource).toContain('className="im-settings-header-actions flex max-w-full flex-wrap items-center justify-end gap-2"');
    expect(headerSource).toMatch(/<button[\s\S]*?className="im-settings-action inline-flex max-w-full shrink-0 items-center whitespace-normal /);
  });

  test('uses icon-only compact actions and hides platform labels', () => {
    expect(compactStyles).toMatch(/\.im-settings-platform-label\s*\{[^}]*display: none;/);
    expect(compactStyles).toMatch(/\.im-settings-header-controls > \.im-settings-header-actions\s*\{[^}]*display: flex;[^}]*gap: 10px;/);
    expect(compactStyles).toMatch(/\.im-settings-header-controls \.im-settings-header-actions \.im-settings-action\s*\{[^}]*width: 20px;[^}]*height: 20px;/);
    expect(compactStyles).toMatch(/\.im-settings-action-label\s*\{[^}]*display: none;/);
  });

  test('shows design tooltips for the compact header actions', () => {
    expect(source).toContain("import Tooltip, { TooltipAppearance, TooltipPosition } from '../ui/Tooltip'");
    expect(headerSource.match(/<Tooltip/g)).toHaveLength(2);
    expect(headerSource.match(/appearance=\{TooltipAppearance\.Employee\}/g)).toHaveLength(2);
    expect(headerSource.match(/position=\{TooltipPosition\.Top\}/g)).toHaveLength(2);
    expect(headerSource).toContain("content={i18nService.t('imConnectivityTest')}");
  });

  test('matches the design switch dimensions throughout IM settings', () => {
    expect(styles).toMatch(/\.im-settings-toggle[\s\S]*?width: 26px !important;[\s\S]*?height: 16px !important;/);
    expect(styles).toMatch(/\.im-settings-toggle-thumb[\s\S]*?width: 12px !important;[\s\S]*?height: 12px !important;/);
    expect(styles).toContain('background: #181818 !important');
    expect(styles).toContain('background: #dedede !important');
    expect(source).toContain('role="switch"');
    expect(source).toContain('aria-checked={isPlatformEnabled(activePlatform)}');
  });

  test('matches the IM footer button sizing and spacing', () => {
    expect(settingsSource).toContain("activeTab === 'im' ? 'im-settings-footer' : ''");
    expect(settingsSource).toContain("activeTab === 'im' ? 'im-settings-footer-button' : ''");
    expect(styles).toMatch(/\.im-settings-footer\s*\{[^}]*column-gap: 12px;/);
    expect(styles).toMatch(/\.im-settings-footer-button\s*\{[^}]*width: 60px;[^}]*height: 40px;[^}]*flex: 0 0 60px;[^}]*border-radius: 12px;[^}]*white-space: nowrap;/);
  });

  test('keeps account and permission labels intact while truncating long account values', () => {
    for (const label of ['imAccountIdLabel', 'imDmPolicyLabel']) {
      expect(source).toMatch(new RegExp(`<span className="shrink-0 whitespace-nowrap text-xs font-medium text-foreground">\\s*\\{i18nService\\.t\\('${label}'\\)\\}`));
    }
    expect(source).toContain('truncate pl-4 text-xs font-medium text-secondary select-text" title={weixinAccountId}');
  });

  test('keeps connectivity labels and icons readable in every state', () => {
    expect(connectivityButtonSource).toContain('className="im-settings-action inline-flex max-w-full shrink-0 items-center whitespace-normal ');
    expect(connectivityButtonSource).toContain('className="shrink-0"');
    expect(connectivityButtonSource).toContain('className="im-settings-action-label"');
    expect(connectivityButtonSource).toContain("i18nService.t('imConnectivityTesting')");
    expect(connectivityButtonSource).toContain("i18nService.t('imConnectivityRetest')");
  });
});
