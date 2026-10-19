import { describe, expect, test } from 'vitest';

import { parseAssistantInlineThinking, stripAssistantInlineThinking } from './assistantVisibleText';

describe('stripAssistantInlineThinking', () => {
  test('keeps normal text unchanged', () => {
    expect(stripAssistantInlineThinking('正常回复')).toBe('正常回复');
  });

  test('removes balanced think blocks', () => {
    expect(stripAssistantInlineThinking('<think>内部推理</think>最终答案')).toBe('最终答案');
    expect(stripAssistantInlineThinking('<thinking>internal</thinking>final answer')).toBe('final answer');
  });

  test('strips orphan closing think tag without dropping earlier visible text', () => {
    const input = 'The user is asking what this image is.\n</think>\n这是一张截图';
    expect(stripAssistantInlineThinking(input)).toBe('The user is asking what this image is.\n\n这是一张截图');
  });

  test('extracts balanced think content for dedicated thinking display', () => {
    expect(parseAssistantInlineThinking('<think>先分析一下</think>最终答案')).toEqual({
      visibleText: '最终答案',
      thinkingText: '先分析一下',
    });
  });

  test('treats leading unclosed think tag as streaming thinking instead of visible text', () => {
    expect(parseAssistantInlineThinking('<think>The user is asking what this is')).toEqual({
      visibleText: '',
      thinkingText: 'The user is asking what this is',
    });
  });

  test('does not eat normal visible text before an unclosed think-like literal', () => {
    expect(parseAssistantInlineThinking('请把 <think> 标签删掉再试')).toEqual({
      visibleText: '请把  标签删掉再试',
      thinkingText: '',
    });
  });
});
