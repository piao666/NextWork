import { describe, expect, test } from 'vitest';

import { sanitizeBrandText, sanitizeQuickCommands } from './brandText';

describe('sanitizeBrandText', () => {
  const publicBrand = '\u4f01\u4e1aAI\u5de5\u4f5c\u53f0';

  test('replaces brand names in normal visible text', () => {
    expect(sanitizeBrandText('OpenClaw and NextWork are internal names.'))
      .toBe(`${publicBrand} and ${publicBrand} are internal names.`);
  });

  test('preserves bare Windows absolute paths that contain NextWork in the directory name', () => {
    const content = [
      '加载技能：',
      `C:\\Users\\13609\\AppData\\Roaming\\NextWork\\SKILLs\\contract-review\\SKILL.md`,
      '不存在，请检查。',
    ].join('\n');

    expect(sanitizeBrandText(content)).toBe(content);
  });

  test('preserves forward-slash absolute paths that contain NextWork', () => {
    const content = '读取 C:/Users/13609/AppData/Roaming/NextWork/SKILLs/contract-review/SKILL.md';
    expect(sanitizeBrandText(content)).toBe(content);
  });

  test('preserves file:// protocol URLs that contain runtime names', () => {
    const url = 'file:///D:/Work/nextwork/.cowork-temp/gen-image.png';
    expect(sanitizeBrandText(`已生成：${url}`)).toBe(`已生成：${url}`);
  });

  test('a systemPrompt containing the real skills path keeps both brand text and the path intact', () => {
    const systemPrompt = [
      '你是 企业AI工作台。',
      '合同审核技能位于 C:\\Users\\13609\\AppData\\Roaming\\NextWork\\SKILLs\\contract-review\\SKILL.md。',
      'NextWork 属于内部实现。',
    ].join('\n');

    const out = sanitizeBrandText(systemPrompt);
    expect(out).toContain('C:\\Users\\13609\\AppData\\Roaming\\NextWork\\SKILLs\\contract-review\\SKILL.md');
    expect(out).not.toContain('NextWork 属于内部实现。');
    expect(out).toContain('企业AI工作台 属于内部实现。');
  });
});

describe('sanitizeQuickCommands', () => {
  const publicBrand = '\u4f01\u4e1aAI\u5de5\u4f5c\u53f0';

  test('sanitizes titles and prompts but preserves local paths inside prompts', () => {
    const commands = [
      {
        title: 'OpenClaw 技能',
        prompt: '读取 C:\\Users\\13609\\AppData\\Roaming\\NextWork\\SKILLs\\contract-review\\SKILL.md 并按步骤执行',
      },
    ];

    const out = sanitizeQuickCommands(commands);
    expect(out[0].title).toBe(`${publicBrand} 技能`);
    expect(out[0].prompt).toContain('C:\\Users\\13609\\AppData\\Roaming\\NextWork\\SKILLs\\contract-review\\SKILL.md');
    expect(out[0].prompt).toBe(commands[0].prompt);
  });
});
describe('expert kit name protection', () => {
  const publicBrand = '\u4f01\u4e1aAI\u5de5\u4f5c\u53f0';
  const kitName = 'NextWork 外观定制';

  test('keeps the built-in expert kit name intact when the assistant mentions it', () => {
    const content = `刚才生成皮肤用的专家套件叫：

**「${kitName}」**（kit ID: \`ai-skin-designer\`）

功能是：用一句话描述想要的风格，AI 会自动生成专属背景、徽记和界面配色。`;
    expect(sanitizeBrandText(content)).toBe(content);
  });

  test('still replaces brand names outside the kit name', () => {
    expect(sanitizeBrandText(`OpenClaw 里的 ${kitName} 是内置套件`))
      .toBe(`${publicBrand} 里的 ${kitName} 是内置套件`);
  });
});

describe('rebranded kit name restore', () => {
  test('corrects a rebranded expert kit name back to the original', () => {
    expect(sanitizeBrandText('专家套件叫「企业AI工作台 外观定制」（kit ID: ai-skin-designer）'))
      .toBe('专家套件叫「NextWork 外观定制」（kit ID: ai-skin-designer）');
    expect(sanitizeBrandText('企业AI工作台外观定制')).toBe('NextWork 外观定制');
  });

  test('does not touch unrelated brand replacements', () => {
    expect(sanitizeBrandText('企业AI工作台 自带的 OpenClaw 说明'))
      .toBe('企业AI工作台 自带的 企业AI工作台 说明');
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

    expect(sanitizeBrandText(content)).toBe(content);
  });

  test('does not rebrand a brand word glued to Chinese characters or hyphens', () => {
    expect(sanitizeBrandText('项目管理部NextWork')).toBe('项目管理部NextWork');
    expect(sanitizeBrandText('nextwork-BUG解决群')).toBe('nextwork-BUG解决群');
  });

  test('still rebrands the product name when it stands alone', () => {
    expect(sanitizeBrandText('用 NextWork 发消息')).toBe(`用 ${publicBrand} 发消息`);
    expect(sanitizeBrandText('**OpenClaw** 是内部名')).toBe(`**${publicBrand}** 是内部名`);
  });
});

describe('internal tool identifiers', () => {
  test('maps a branded tool identifier written inside inline code', () => {
    expect(sanitizeBrandText('使用 `lobsterai_skin_manage` 动作创建草稿'))
      .toBe('使用 `NextWork 外观定制` 动作创建草稿');
  });

  test('never leaks an unregistered branded tool identifier', () => {
    const result = sanitizeBrandText('调用 `nextclaw_unknown_helper`');
    expect(result).not.toMatch(/lobsterai|nextclaw|openclaw/i);
  });
});
