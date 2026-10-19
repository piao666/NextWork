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

describe('business entity names keep their English spelling', () => {
  const publicBrand = '企业AI工作台';

  test('does not rebrand a DingTalk group name that mixes English and Chinese', () => {
    const content = [
      '消息已成功发送到 nextwork龙虾产研群。',
      '- 群名称/收件人：nextwork龙虾产研群',
      '- 群成员数：21人',
    ].join('\n');

    expect(sanitizeUserVisibleBrandText(content)).toBe(content);
  });

  test('does not rebrand a brand word glued to Chinese characters or hyphens', () => {
    expect(sanitizeUserVisibleBrandText('项目管理部NextWork')).toBe('项目管理部NextWork');
    expect(sanitizeUserVisibleBrandText('nextwork-BUG解决群')).toBe('nextwork-BUG解决群');
  });

  test('still rebrands the product name when it stands alone', () => {
    expect(sanitizeUserVisibleBrandText('用 NextWork 发消息')).toBe(`用 ${publicBrand} 发消息`);
    expect(sanitizeUserVisibleBrandText('**OpenClaw** 是内部名')).toBe(`**${publicBrand}** 是内部名`);
  });
});

describe('thinking process internal tool names', () => {
  const publicBrand = '\u4f01\u4e1aAI\u5de5\u4f5c\u53f0';

  test('never leaks a branded tool identifier written inside inline code', () => {
    const content = [
      '用户希望为企业AI工作台设计一个浪漫花海主题的皮肤。根据所选套件和技能，我需要使用 `skin-creator` 工作流，包括：',
      '',
      '1. 使用 `lobsterai_skin_manage` 动作 "create_draft" 创建草稿',
      '2. 通过 `nextclaw_image_generate` 生成两张图片',
    ].join('\n');

    const result = sanitizeUserVisibleBrandText(content);

    expect(result).not.toMatch(/lobsterai/i);
    expect(result).not.toMatch(/nextclaw/i);
    expect(result).toContain('`NextWork 外观定制` 动作 "create_draft" 创建草稿');
    expect(result).toContain('`图片生成`');
    expect(result).toContain('用户希望为企业AI工作台设计一个浪漫花海主题的皮肤。');
  });

  test('still hides unregistered internal tool names', () => {
    const result = sanitizeUserVisibleBrandText('调用 `lobsterai_unknown_helper` 继续');
    expect(result).not.toMatch(/lobsterai/i);
    expect(result).toBe(`调用 \`${publicBrand}_unknown_helper\` 继续`);
  });

  test('keeps brand-free inline code untouched', () => {
    expect(sanitizeUserVisibleBrandText('使用 `skin-creator` 工作流'))
      .toBe('使用 `skin-creator` 工作流');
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
