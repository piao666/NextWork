import { describe, expect, test } from 'vitest';

import {
  isValidCategory,
  isValidComplexity,
  VALID_CATEGORIES,
  VALID_COMPLEXITIES,
} from './directCoworkClassifyContract';
import { CATEGORY_DIMENSION } from './intentModelRouting';

describe('directCoworkClassifyContract（B2 共享契约）', () => {
  test('十类 category 与榜单维度映射表的键完全一致', () => {
    expect([...VALID_CATEGORIES].sort()).toEqual(Object.keys(CATEGORY_DIMENSION).sort());
  });

  test('十类恰好十个、四档恰好四个，且不重复', () => {
    expect(new Set(VALID_CATEGORIES).size).toBe(10);
    expect(new Set(VALID_COMPLEXITIES).size).toBe(4);
  });

  test.each(['chitchat', 'code:debugging', 'reasoning:analysis'])('合法类别「%s」→ true', (value) => {
    expect(isValidCategory(value)).toBe(true);
  });

  test.each([
    'inherited:strong',
    'unknown',
    ' chitchat',
    'Chitchat',
    '',
    null,
    undefined,
    3,
  ])('非法类别 %j → false', (value) => {
    expect(isValidCategory(value)).toBe(false);
  });

  test.each(['simple', 'reasoning'])('合法复杂度「%s」→ true', (value) => {
    expect(isValidComplexity(value)).toBe(true);
  });

  test.each(['ultra', 'Simple', '', null])('非法复杂度 %j → false', (value) => {
    expect(isValidComplexity(value)).toBe(false);
  });
});
