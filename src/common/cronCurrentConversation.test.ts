import { describe, expect, test } from 'vitest';

import { stripCronCurrentConversationBlock } from './cronCurrentConversation';

// 引擎侧原文的复刻（openclaw/src/cron/isolated-agent/run-current-context.ts 的
// CURRENT_CONTEXT_HEADER 与 truncateContextLine 的 `- User: ` / `- Assistant: ` 前缀）
// —— 逐字照抄：正则锚在这几句的结构上，引擎改形态时这里应当先红。
const HEADER = 'Recent conversation:';

const buildBlock = (lines: string[]): string => [HEADER, ...lines].join('\n');

// 2026-11-07 用户截图：「每日成语分享」的气泡顶部露出一整段英文块头 + 中文条目。
// 外层 [cron:…] 前缀剥掉后，这段引擎拼在 prompt 最前面的近期对话摘录就裸在外面。
describe('stripCronCurrentConversationBlock', () => {
  test('剥掉整块，只留任务正文', () => {
    const prompt = `${buildBlock([
      '- Assistant: 北京现在 **9℃**（体感 8℃），出门记得加件外套。',
      '- User: 明天早上八点提醒我开会',
    ])}\n\n请分享今天的成语`;
    expect(stripCronCurrentConversationBlock(prompt)).toBe('请分享今天的成语');
  });

  test('摘录行超长（引擎截到 220 字）也只切到块尾', () => {
    const longLine = `- Assistant: ${'北'.repeat(210)}...`;
    const prompt = `${buildBlock([longLine, longLine, longLine])}\n\n请分享今天的成语`;
    expect(stripCronCurrentConversationBlock(prompt)).toBe('请分享今天的成语');
  });

  test('CRLF 换行同样命中', () => {
    const prompt = `${HEADER}\r\n- User: 你好\r\n\r\n请分享今天的成语`;
    expect(stripCronCurrentConversationBlock(prompt)).toBe('请分享今天的成语');
  });

  test('块头在正文中段时不误删', () => {
    // 用户自己就可能写这么一句，只有「文首独占一行」才认。
    const userText = '请解释下面这段话：\nRecent conversation:\n- User: 示例\n这是我的问题';
    expect(stripCronCurrentConversationBlock(userText)).toBe(userText);
  });

  test('块头后面不是角色行时整块保留（失配方向选不剥）', () => {
    // 引擎的行格式变了（或用户自己写了这句），宁可不剥也不要吃掉任务正文。
    const prompt = `${HEADER}\n这是用户的正文第一行\n请照做`;
    expect(stripCronCurrentConversationBlock(prompt)).toBe(prompt);
  });

  test('角色行只认行首的 `- User:` / `- Assistant:`，正文里的不算', () => {
    const prompt = '请把这句话翻译成英文：- User: hello';
    expect(stripCronCurrentConversationBlock(prompt)).toBe(prompt);
  });

  test('不含该块的消息一字不动', () => {
    expect(stripCronCurrentConversationBlock('普通消息')).toBe('普通消息');
    expect(stripCronCurrentConversationBlock('')).toBe('');
    expect(stripCronCurrentConversationBlock('Recent conversation')).toBe('Recent conversation');
  });

  test('幂等', () => {
    const prompt = `${buildBlock(['- User: 你好'])}\n\n请分享今天的成语`;
    const once = stripCronCurrentConversationBlock(prompt);
    expect(stripCronCurrentConversationBlock(once)).toBe(once);
  });
});
