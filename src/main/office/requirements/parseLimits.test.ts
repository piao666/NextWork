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
});
