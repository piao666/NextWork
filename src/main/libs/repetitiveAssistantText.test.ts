import { describe, expect, test } from 'vitest';

import {
  isRepetitiveAssistantText,
  REPETITIVE_OUTPUT_MAX_DISTINCT_CHARS,
  REPETITIVE_OUTPUT_MIN_CHARS,
} from './repetitiveAssistantText';

describe('isRepetitiveAssistantText', () => {
  test('flags the 2026-11-12 production degeneration (251 "!")', () => {
    expect(isRepetitiveAssistantText('!'.repeat(251))).toBe(true);
  });

  test('tolerates surrounding whitespace and line breaks', () => {
    const text = `  ${'!'.repeat(200)}\n${'!'.repeat(50)}\n  `;
    expect(isRepetitiveAssistantText(text)).toBe(true);
  });

  test('ignores text shorter than the minimum length', () => {
    expect(isRepetitiveAssistantText('!'.repeat(REPETITIVE_OUTPUT_MIN_CHARS - 1))).toBe(false);
  });

  test('ignores ordinary prose that repeats a character briefly', () => {
    expect(
      isRepetitiveAssistantText(
        `${'a'.repeat(100)} 这句话是正常回答，长度早就过百了，但它有足够多的不同字符。`,
      ),
    ).toBe(false);
  });

  test('ignores a long markdown table separator (common legitimate answer)', () => {
    expect(isRepetitiveAssistantText('|---|---|'.repeat(20))).toBe(false);
  });

  test('ignores text with more distinct characters than the limit', () => {
    const text = 'ab'.repeat(REPETITIVE_OUTPUT_MAX_DISTINCT_CHARS * 60) + 'c';
    expect(isRepetitiveAssistantText(text)).toBe(false);
  });

  test('ignores an empty answer', () => {
    expect(isRepetitiveAssistantText('   \n  ')).toBe(false);
  });
});
