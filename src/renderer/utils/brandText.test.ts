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