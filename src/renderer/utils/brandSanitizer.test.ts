import { describe, expect, test } from 'vitest';

import { sanitizeUserVisibleBrandText } from './brandSanitizer';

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

  test('preserves a bare absolute local path that contains NextWork but no openclaw', () => {
    const content = [
      `${publicBrand} 已为你生成天气页面：`,
      'C:/Users/cy599/NextWork/project/index.html',
      `点击即可打开。`,
    ].join('\n');

    expect(sanitizeUserVisibleBrandText(content)).toBe([
      `${publicBrand} 已为你生成天气页面：`,
      'C:/Users/cy599/NextWork/project/index.html',
      `点击即可打开。`,
    ].join('\n'));
  });
});
