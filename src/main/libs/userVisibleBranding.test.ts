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

describe('expert kit name protection', () => {
  const publicBrand = '\u4f01\u4e1aAI\u5de5\u4f5c\u53f0';
  const kitName = 'NextWork 外观定制';

  test('keeps the built-in expert kit name intact when the assistant mentions it', () => {
    const content = `刚才生成皮肤用的专家套件叫：

**「${kitName}」**（kit ID: \`ai-skin-designer\`）

功能是：用一句话描述想要的风格，AI 会自动生成专属背景、徽记和界面配色。`;
    expect(sanitizeUserVisibleBrandText(content)).toBe(content);
  });

  test('still replaces brand names outside the kit name', () => {
    expect(sanitizeUserVisibleBrandText(`OpenClaw 里的 ${kitName} 是内置套件`))
      .toBe(`${publicBrand} 里的 ${kitName} 是内置套件`);
  });
});

describe('rebranded kit name restore', () => {
  test('corrects a rebranded expert kit name back to the original', () => {
    expect(sanitizeUserVisibleBrandText('专家套件叫「企业AI工作台 外观定制」（kit ID: ai-skin-designer）'))
      .toBe('专家套件叫「NextWork 外观定制」（kit ID: ai-skin-designer）');
    expect(sanitizeUserVisibleBrandText('企业AI工作台外观定制')).toBe('NextWork 外观定制');
  });

  test('does not touch unrelated brand replacements', () => {
    expect(sanitizeUserVisibleBrandText('企业AI工作台 自带的 OpenClaw 说明'))
      .toBe('企业AI工作台 自带的 企业AI工作台 说明');
  });
});

describe('internal tool identifiers', () => {
  test('maps a branded tool identifier written inside inline code', () => {
    expect(sanitizeUserVisibleBrandText('使用 `lobsterai_skin_manage` 动作创建草稿'))
      .toBe('使用 `NextWork 外观定制` 动作创建草稿');
  });

  test('never leaks an unregistered branded tool identifier', () => {
    const result = sanitizeUserVisibleBrandText('调用 `nextclaw_unknown_helper`');
    expect(result).not.toMatch(/lobsterai|nextclaw|openclaw/i);
  });
});
