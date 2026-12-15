import { describe, expect, test } from 'vitest';

import { SourceBlockType } from '../../../shared/office/requirements/constants';
import type { SourceBlock } from '../../../shared/office/requirements/types';
import { enforceParseTextBudget, PARSE_LIMITS } from './parseLimits';

function block(text: string, order: number): SourceBlock {
  return {
    sourceId: '',
    blockId: `b-${order}`,
    order,
    type: SourceBlockType.Paragraph,
    text,
    anchor: { kind: 'pdf', page: order + 1 },
    parseMethod: 'native',
  };
}

describe('enforceParseTextBudget', () => {
  test('keeps blocks within budget and truncates the boundary block', () => {
    const result = enforceParseTextBudget([block('abcd', 0), block('efgh', 1), block('ijkl', 2)], 6);
    expect(result.exceeded).toBe(true);
    expect(result.blocks.map(b => b.text)).toEqual(['abcd', 'ef']);
    expect(result.blocks[1].needsReview).toBe(true);
  });

  test('reports no truncation when everything fits and exposes byte limits', () => {
    const result = enforceParseTextBudget([block('abcd', 0)], 4);
    expect(result.exceeded).toBe(false);
    expect(result.blocks).toHaveLength(1);
    expect(PARSE_LIMITS.maxInputBytes).toBe(150 * 1024 * 1024);
    expect(PARSE_LIMITS.maxTextBytes).toBe(16 * 1024 * 1024);
    expect(PARSE_LIMITS.timeoutMs).toBe(180_000);
  });

  test('truncates on UTF-8 character boundaries without exceeding the byte budget', () => {
    const cases: { text: string; maxBytes: number; expected: string }[] = [
      { text: '中文', maxBytes: 4, expected: '中' },
      { text: '中文', maxBytes: 5, expected: '中' },
      { text: 'a中b', maxBytes: 2, expected: 'a' },
      { text: '中ab', maxBytes: 4, expected: '中a' },
      { text: '😀x', maxBytes: 1, expected: '' },
      { text: '😀x', maxBytes: 2, expected: '' },
      { text: '😀x', maxBytes: 3, expected: '' },
      { text: '😀x', maxBytes: 4, expected: '😀' },
      { text: 'a😀b', maxBytes: 2, expected: 'a' },
    ];
    for (const { text, maxBytes, expected } of cases) {
      const result = enforceParseTextBudget([block(text, 0)], maxBytes);
      expect(result.exceeded).toBe(true);
      expect(result.blocks).toHaveLength(1);
      expect(result.blocks[0].text).toBe(expected);
      expect(result.blocks[0].needsReview).toBe(true);
      expect(result.blocks[0].text).not.toContain('\uFFFD');
      expect(Buffer.byteLength(result.blocks[0].text, 'utf8')).toBeLessThanOrEqual(maxBytes);
    }
  });

  test('uses only the remaining budget for a multibyte boundary block', () => {
    const result = enforceParseTextBudget([block('中', 0), block('文ab', 1)], 4);
    expect(result.exceeded).toBe(true);
    expect(result.blocks.map(item => item.text)).toEqual(['中', '']);
    expect(result.blocks[1].needsReview).toBe(true);
    expect(result.blocks.reduce((total, item) => total + Buffer.byteLength(item.text, 'utf8'), 0)).toBeLessThanOrEqual(4);
  });
});
