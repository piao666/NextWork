import { describe, expect, test } from 'vitest';

import { sanitizeUserVisibleBrandText } from './userVisibleBranding';

describe('sanitizeUserVisibleBrandText', () => {
  const publicBrand = '\u4f01\u4e1aAI\u5de5\u4f5c\u53f0';

  test('replaces brand names in normal visible text', () => {
    expect(sanitizeUserVisibleBrandText('OpenClaw and LobsterAI are internal names.'))
      .toBe(`${publicBrand} and ${publicBrand} are internal names.`);
  });

  test('preserves markdown link destinations that contain runtime paths', () => {
    const content = [
      'OpenClaw generated a file:',
      '[report.pdf](file:///Users/fengyan/Library/Application%20Support/NextWorkTest/openclaw/state/workspace-main/report.pdf)',
    ].join(' ');

    expect(sanitizeUserVisibleBrandText(content)).toBe([
      `${publicBrand} generated a file:`,
      '[report.pdf](file:///Users/fengyan/Library/Application%20Support/NextWorkTest/openclaw/state/workspace-main/report.pdf)',
    ].join(' '));
  });

  test('preserves inline code and bare local paths that contain runtime names', () => {
    const content = [
      '`openclaw`',
      '/Users/fengyan/Library/Application Support/NextWorkTest/openclaw/state/workspace-main/report.pdf',
      'OpenClaw',
    ].join('\n');

    expect(sanitizeUserVisibleBrandText(content)).toBe([
      '`openclaw`',
      '/Users/fengyan/Library/Application Support/NextWorkTest/openclaw/state/workspace-main/report.pdf',
      publicBrand,
    ].join('\n'));
  });
});
