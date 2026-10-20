import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

const source = readFileSync(new URL('./IMSettings.tsx', import.meta.url), 'utf8');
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
  test('uses the IM pane width to move platform navigation above the content', () => {
    expect(source).toContain("import './IMSettings.css'");
    expect(styles).toContain('container: im-settings / inline-size');
    expect(styles).toContain('grid-template-columns: 11rem minmax(0, 1fr)');
    expect(compactStyles).toContain('@container im-settings (max-width: 40rem)');
    expect(compactStyles).toMatch(/\.im-settings-platform-list\s*\{[^}]*grid-column: 1 \/ -1;[^}]*grid-row: 1;[^}]*grid-template-columns: repeat\(auto-fit, minmax\(8\.5rem, 1fr\)\)/);
    expect(compactStyles).toMatch(/\.im-settings-content\s*\{[^}]*grid-column: 1 \/ -1;[^}]*grid-row: 2;/);
    expect(source).not.toContain('w-44 flex-shrink-0 space-y-1.5');
    expect(source).toContain('im-settings-content min-h-0 min-w-0');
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
    expect(headerSource).toContain('className="im-settings-header-actions ml-auto flex max-w-full flex-wrap items-center justify-end gap-2"');
    expect(headerSource).toMatch(/<button[\s\S]*?className="inline-flex max-w-full shrink-0 items-center whitespace-normal /);
  });

  test('aligns both compact actions on one row instead of a right-aligned stack', () => {
    expect(compactStyles).toMatch(/\.im-settings-header\s*\{[^}]*flex-direction: column;[^}]*align-items: stretch;/);
    expect(compactStyles).toMatch(/\.im-settings-header-actions\s*\{[^}]*display: grid;[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);[^}]*align-items: stretch;[^}]*margin-left: 0;/);
  });

  test('keeps account and permission labels intact while truncating long account values', () => {
    for (const label of ['imAccountIdLabel', 'imDmPolicyLabel']) {
      expect(source).toMatch(new RegExp(`<span className="shrink-0 whitespace-nowrap text-xs font-medium text-foreground">\\s*\\{i18nService\\.t\\('${label}'\\)\\}`));
    }
    expect(source).toContain('truncate pl-4 text-xs font-medium text-secondary select-text" title={weixinAccountId}');
  });

  test('keeps connectivity labels and icons readable in every state', () => {
    expect(connectivityButtonSource).toContain('className="inline-flex max-w-full shrink-0 items-center whitespace-normal ');
    expect(connectivityButtonSource).toContain('className="h-3.5 w-3.5 shrink-0 mr-1.5"');
    expect(connectivityButtonSource).toContain("i18nService.t('imConnectivityTesting')");
    expect(connectivityButtonSource).toContain("i18nService.t('imConnectivityRetest')");
  });
});
