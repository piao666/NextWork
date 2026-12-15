/**
 * 内容一致性校验单元测试（审查问题 2 的可确定项口径）。
 */
import { describe, expect, test } from 'vitest';

import type { ProposedRequirement } from '../../../shared/office/requirements/types';
import { inferredUnit } from './normalizeValue';
import { chineseNumberToValue, extractFontSizePts, extractQuoteNumbers } from './validate';

describe('chineseNumberToValue', () => {
  test.each([
    ['贰万', 20000],
    ['壹拾贰万', 120000],
    ['三百万', 3000000],
    ['壹亿', 100000000],
    ['伍仟', 5000],
    ['拾', 10],
    ['贰万元整', null], // "元"非数字字符 → 整体解析失败（调用方按词段提取）
  ])('%s → %s', (input, expected) => {
    expect(chineseNumberToValue(input)).toBe(expected);
  });
});

describe('extractQuoteNumbers', () => {
  test('arabic with 万/亿 scaling', () => {
    expect(extractQuoteNumbers('保证金2万元')).toContain(20000);
    expect(extractQuoteNumbers('预算1.5亿元')).toContain(150000000);
  });
  test('chinese numerals in sentence', () => {
    const nums = extractQuoteNumbers('投标保证金应为人民币贰万元整。');
    expect(nums).toContain(20000);
  });
  test('date digits are also candidates (consistency check uses date path first)', () => {
    expect(extractQuoteNumbers('2026年12月20日')).toContain(2026);
  });
});

describe('extractFontSizePts (审查 E：完整词匹配)', () => {
  test('「小四号」解析为 12pt，不是子串「四号」14pt', () => {
    expect(extractFontSizePts('正文必须使用小四号。')).toEqual([12]);
  });
  test('「四号」解析为 14pt', () => {
    expect(extractFontSizePts('正文使用四号字体。')).toEqual([14]);
  });
});

describe('inferredUnit (原始引文边界)', () => {
  const quoteOnly = (value: number, subject = 'payment.amount') => ({ value, subject }) as ProposedRequirement;

  test('keeps value-bearing marks and units from the raw quote instead of normalized text', () => {
    expect(inferredUnit(quoteOnly(-5), '变化幅度为-5%。')).toBe('%');
    expect(inferredUnit(quoteOnly(50), '占比为50％。')).toBe('％');
    expect(inferredUnit(quoteOnly(20000), '人民币贰万元整。')).toBe('元');
    expect(inferredUnit(quoteOnly(1.5), '金额为1.5万元。')).toBe('万元');
  });

  test('does not invent a unit when the raw quote does not contain one', () => {
    expect(inferredUnit(quoteOnly(5), '数量为 5 。')).toBeUndefined();
    expect(inferredUnit(quoteOnly(15), '金额为1.5万元。')).toBeUndefined();
  });
});
