import { describe, expect, test } from 'vitest';

import {
  CUSTOMER_BRACKET_ASK_USER,
  CUSTOMER_PLAIN_TEXT_ASK_USER,
  CUSTOMER_PLAIN_TEXT_ASK_USER_IDS,
} from '../../../tests/fixtures/askUserPlainText';
import {
  extractAskUserCallFromAssistantText,
  extractOpenClawAssistantStreamDelta,
  extractOpenClawAssistantStreamParts,
  extractOpenClawAssistantStreamText,
  stripToolCallXmlFromAssistantText,
} from './openclawAssistantText';

describe('extractOpenClawAssistantStreamText', () => {
  test('extracts direct text field', () => {
    expect(extractOpenClawAssistantStreamText({ text: 'hello' })).toBe('hello');
  });

  test('extracts a raw delta without trimming token-boundary whitespace', () => {
    expect(extractOpenClawAssistantStreamDelta({ delta: ' world ' })).toBe(' world ');
  });

  test('extracts nested content parts', () => {
    expect(
      extractOpenClawAssistantStreamText({
        content: {
          parts: [
            { text: 'first' },
            { text: 'second' },
          ],
        },
      })
    ).toBe('first\nsecond');
  });

  test('extracts output_text and candidate text', () => {
    expect(
      extractOpenClawAssistantStreamText({
        candidates: [
          {
            content: [{ type: 'output_text', text: 'candidate output' }],
          },
        ],
      })
    ).toBe('candidate output');
  });

  test('extracts OpenAI-compatible reasoning fields as thinking', () => {
    expect(
      extractOpenClawAssistantStreamParts({
        content: [
          { type: 'text', text: 'visible answer' },
          { reasoning_content: 'check the config first' },
        ],
      })
    ).toEqual({
      text: 'visible answer',
      thinking: 'check the config first',
    });
  });

  test('strips leaked inline thinking tags from visible assistant text without dropping prior visible text', () => {
    expect(
      extractOpenClawAssistantStreamText({
        text: 'The user wants a summary.\n</think>\n这是最终答案',
      })
    ).toBe('The user wants a summary.\n\n这是最终答案');
  });

  test('converts balanced think tags into separate thinking output', () => {
    expect(
      extractOpenClawAssistantStreamParts({
        text: '<think>先看图像细节</think>这是一张截图',
      })
    ).toEqual({
      text: '这是一张截图',
      thinking: '先看图像细节',
    });
  });
});

/**
 * 2026-10-26 客户机 `存储选型-a67854f1`（Mac / 1.0.4 / kimi-k2.6）的形态：
 * 模型把 ask_user 写成正文文本，而不是走结构化 tool_calls。下面这组用例锁的是
 * 「壳和芯一起剥」—— 老正则只把 `<invoke>…</invoke>` 列进整段吞那一支，`<tool_call>`
 * 落在只删标签那一支，于是 JSON 光秃秃地摆到了用户面前。
 *
 * 文本是**逐字**现场（见 tests/fixtures/askUserPlainText.ts），不是简化版 ——
 * 简化版看不出「剥完还剩一片空白」这个真正的用户观感。
 */
const CUSTOMER_SHAPED_TEXT = CUSTOMER_PLAIN_TEXT_ASK_USER;

describe('stripToolCallXmlFromAssistantText', () => {
  test('swallows the whole tool_call block instead of only its tags', () => {
    const out = stripToolCallXmlFromAssistantText(CUSTOMER_SHAPED_TEXT);

    expect(out).not.toContain('"tool_name"');
    expect(out).not.toContain('current_storage_tech');
    expect(out).not.toContain('<tool_call>');
    expect(out).not.toContain('</tool_call>');
  });

  test('keeps the prose on both sides of the leaked block', () => {
    const out = stripToolCallXmlFromAssistantText(CUSTOMER_SHAPED_TEXT);

    expect(out).toContain('明白，这是关键背景。');
    expect(out).toContain('在你回答的同时');
    expect(out.endsWith('- 风险点和回滚策略')).toBe(true);
  });

  test('keeps the fenced diagram and inline paths the user is meant to read', () => {
    const out = stripToolCallXmlFromAssistantText(CUSTOMER_SHAPED_TEXT);

    // 围栏里的架构图与行内 `/data/files/xxx.jpg` 都在正文里，剥的时候不能连带吃掉。
    expect(out).toContain('【现状】');
    expect(out).toContain('/data/files/xxx.jpg');
  });

  test('leaves text without tool-call syntax untouched', () => {
    const prose = '这段正文里没有任何工具调用标记。';
    expect(stripToolCallXmlFromAssistantText(prose)).toBe(prose);
  });

  test('keeps tool-call examples that the user asked to see inside fenced code', () => {
    const doc = '写法是这样：\n\n```\n<tool_call>\n{"tool_name": "ask_user"}\n</tool_call>\n```\n';
    expect(stripToolCallXmlFromAssistantText(doc)).toContain('"tool_name"');
  });
});

describe('extractAskUserCallFromAssistantText', () => {
  test('recovers every question the customer saw leaked as raw JSON', () => {
    const questions = extractAskUserCallFromAssistantText(CUSTOMER_SHAPED_TEXT);

    expect(questions?.map((question) => question.id)).toEqual(
      [...CUSTOMER_PLAIN_TEXT_ASK_USER_IDS],
    );
    expect(questions?.[0]).toMatchObject({
      header: '现有存储技术',
      question: '你目前的文件存储服务器用的是什么技术方案？',
    });
    expect((questions?.[0]?.options as unknown[])[0]).toMatchObject({
      label: '本地文件系统/NAS（Linux挂载目录）',
      description: '最常见，应用直接读写本地目录',
    });
    expect((questions?.[1]?.options as unknown[])).toHaveLength(3);
    expect((questions?.[2]?.options as unknown[])).toHaveLength(4);
  });

  test('accepts the OpenAI-style name/arguments spelling', () => {
    const text = '<tool_call>\n{"name": "ask_user", "arguments": {"questions": [{"question": "选哪个？"}]}}\n</tool_call>';
    expect(extractAskUserCallFromAssistantText(text)).toHaveLength(1);
  });

  test('ignores other tools', () => {
    const text = '<tool_call>\n{"tool_name": "Bash", "args": {"command": "ls"}}\n</tool_call>';
    expect(extractAskUserCallFromAssistantText(text)).toBeNull();
  });

  test('ignores questions that a card could not render', () => {
    const noQuestions = '<tool_call>\n{"tool_name": "ask_user", "args": {}}\n</tool_call>';
    expect(extractAskUserCallFromAssistantText(noQuestions)).toBeNull();

    const emptyQuestions = '<tool_call>\n{"tool_name": "ask_user", "args": {"questions": []}}\n</tool_call>';
    expect(extractAskUserCallFromAssistantText(emptyQuestions)).toBeNull();

    const questionWithoutText = '<tool_call>\n{"tool_name": "ask_user", "args": {"questions": [{"id": "a"}]}}\n</tool_call>';
    expect(extractAskUserCallFromAssistantText(questionWithoutText)).toBeNull();
  });

  test('does not mine tool-call examples out of fenced code', () => {
    const doc = '```\n<tool_call>\n{"tool_name": "ask_user", "args": {"questions": [{"question": "示例"}]}}\n</tool_call>\n```';
    expect(extractAskUserCallFromAssistantText(doc)).toBeNull();
  });
});

describe('方括号形态的 ask_user（2026-11-23 诊断包 32a54bb4 现场）', () => {
  test('recovers the question from the verbatim, truncated bracket call', () => {
    const questions = extractAskUserCallFromAssistantText(CUSTOMER_BRACKET_ASK_USER);
    expect(questions).toHaveLength(1);
    expect(questions?.[0]).toMatchObject({
      id: 'line_type',
      header: '折线口径',
      question: '2025 年的折线图，你要的是哪一种？',
    });
    expect(questions?.[0]?.options as unknown[]).toHaveLength(3);
  });

  test('strips the bracket call but keeps the explanation prose', () => {
    const out = stripToolCallXmlFromAssistantText(CUSTOMER_BRACKET_ASK_USER);
    expect(out).not.toContain('ask_user');
    expect(out).not.toContain('line_type');
    expect(out).toContain('## 先说明原因');
    expect(out.endsWith('我不想再猜错一次。')).toBe(true);
  });

  test('handles a well-formed bracket call and keeps text after it', () => {
    const text = '前言\n[ask_user questions: [{"id":"a","question":"选哪个？","options":[{"label":"甲"}]}]]\n后记';
    expect(extractAskUserCallFromAssistantText(text)).toHaveLength(1);
    expect(stripToolCallXmlFromAssistantText(text)).toBe('前言\n\n后记');
  });

  test('accepts an object payload with a questions key', () => {
    const text = '[ask_user {"questions":[{"question":"选哪个？"}]}]';
    expect(extractAskUserCallFromAssistantText(text)).toHaveLength(1);
  });

  test('leaves unrecoverable or unrelated bracket text alone', () => {
    const noQuestion = '[ask_user questions: [{"id":"a"}]]';
    expect(extractAskUserCallFromAssistantText(noQuestion)).toBeNull();
    expect(stripToolCallXmlFromAssistantText(noQuestion)).toBe(noQuestion);

    const midString = '[ask_user questions: [{"question":"选哪';
    expect(extractAskUserCallFromAssistantText(midString)).toBeNull();

    const prose = '有问题时调用 [ask_user] 工具即可。';
    expect(stripToolCallXmlFromAssistantText(prose)).toBe(prose);

    const embed = '[embed ref="cv_123" title="图" height="400" /]';
    expect(stripToolCallXmlFromAssistantText(embed)).toBe(embed);
  });

  test('does not touch bracket calls inside code', () => {
    const doc = '示例：\n```\n[ask_user questions: [{"question":"示例"}]]\n```';
    expect(extractAskUserCallFromAssistantText(doc)).toBeNull();
    expect(stripToolCallXmlFromAssistantText(doc)).toBe(doc);
  });
});

describe('stripToolCallXmlFromAssistantText · 模型停止标记泄漏（2026-11-04 c8ab49c5 现场）', () => {
  // glm-5.3 在正文收尾后多吐一行 RL 停止标记，引擎原样透传。入口收口在本函数：
  // 标记不含工具调用字样，必须越过 quick-re 短路剥掉 —— 见 modelStopMarkers.ts。
  test('strips a leaked stop-marker tail even without tool-call syntax', () => {
    const leaked = '对照三天验收标准逐条打勾。\n\n<PUNISH_STOP>';
    expect(stripToolCallXmlFromAssistantText(leaked)).toBe('对照三天验收标准逐条打勾。');
  });

  test('strips the marker tail when tool-call XML is also present', () => {
    const both = '先说结论。\n<invoke>\n{"tool_name": "ask_user"}\n</invoke>\n收尾。\n\n<PUNISH_STOP>';
    const out = stripToolCallXmlFromAssistantText(both);
    expect(out).not.toContain('ask_user');
    expect(out).not.toContain('PUNISH_STOP');
    expect(out).toContain('收尾。');
  });
});
