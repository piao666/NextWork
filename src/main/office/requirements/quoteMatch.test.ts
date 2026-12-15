import { describe, expect, test } from 'vitest';

import { quoteMatchesText } from './quoteMatch';

describe('quoteMatchesText', () => {
  test('matches exact and normalized text without breaking value checks', () => {
    expect(quoteMatchesText('正文须使用小四号字体。', '正文须使用小四号字体')).toBe(true);
    expect(quoteMatchesText('Hello, World!', 'hello world')).toBe(true);
    expect(quoteMatchesText('必须为2万元', '必须为 2 万元。')).toBe(true);
    expect(quoteMatchesText('正文须使用小四号字体。', '正文须使用五号字体')).toBe(false);
  });

  test('verifies ellipsis and cross-page quote segments in document order', () => {
    const source = '第一条 投标保证金必须为2万元。第二条 履约保证金必须为3万元。';
    expect(quoteMatchesText(source, '投标保证金必须为2万元……履约保证金必须为3万元')).toBe(true);
    expect(quoteMatchesText(source, '投标保证金必须为2万元…履约保证金必须为3万元')).toBe(true);
    expect(quoteMatchesText('PAGEONE [[PAGE_BREAK]] PAGETWO', 'PAGEONE [[PAGE_BREAK]] PAGETWO')).toBe(true);
    expect(quoteMatchesText(source, '履约保证金必须为3万元…投标保证金必须为2万元')).toBe(false);
  });

  test('rejects distant segments and joins line-end hyphenation', () => {
    const distant = 'A' + 'x'.repeat(6000) + 'B';
    expect(quoteMatchesText(distant, 'A...B')).toBe(false);
    expect(quoteMatchesText('indem-\nnification clause', 'indemnification clause')).toBe(true);
    expect(quoteMatchesText('plain text', '')).toBe(false);
  });

  test('keeps MAX_GAP_CHARS boundary semantics', () => {
    expect(quoteMatchesText('A' + 'x'.repeat(5000) + 'B', 'A...B')).toBe(true);
    expect(quoteMatchesText('A' + 'x'.repeat(5001) + 'B', 'A...B')).toBe(false);
  });

  test('backtracks to later repeated occurrences to satisfy the whole segment chain', () => {
    const filler = 'x'.repeat(6000);
    const source = '甲 乙' + filler + '甲 乙 丙';
    // Greedy matching takes the first 甲/乙 and then cannot reach 丙 within the gap.
    expect(quoteMatchesText(source, '甲...乙...丙')).toBe(true);
    const brokenTail = '甲 乙' + filler + '甲 丙';
    expect(quoteMatchesText(brokenTail, '甲...乙...丙')).toBe(false);
  });

  test('does not collapse distinct numeric values or meaning-bearing symbols', () => {
    expect(quoteMatchesText('值为15万元', '值为1.5万元')).toBe(false);
    expect(quoteMatchesText('值为1.5万元', '值为15万元')).toBe(false);
    expect(quoteMatchesText('温度为-5度', '温度为5度')).toBe(false);
    expect(quoteMatchesText('温度为5度', '温度为-5度')).toBe(false);
    expect(quoteMatchesText('金额为1,000元', '金额为1000元')).toBe(false);
    expect(quoteMatchesText('金额为1000元', '金额为1,000元')).toBe(false);
    expect(quoteMatchesText('预算为$100', '预算为100')).toBe(false);
    expect(quoteMatchesText('预算为$100', '预算为¥100')).toBe(false);
    expect(quoteMatchesText('占比为50%', '占比为50')).toBe(false);
    expect(quoteMatchesText('占比为50％', '占比为50')).toBe(false);
    expect(quoteMatchesText('范围5-10个', '范围510个')).toBe(false);
    expect(quoteMatchesText('数值为.5', '数值为5')).toBe(false);
    expect(quoteMatchesText('温度为30℃', '温度为30')).toBe(false);
    expect(quoteMatchesText('温度为30°C', '温度为30C')).toBe(false);
    expect(quoteMatchesText('第一条 金额15万元。第二条 金额20万元。', '金额1.5万元…金额20万元')).toBe(false);
  });

  test('does not locate a quote inside a larger numeric or symbolic token', () => {
    expect(quoteMatchesText('预算为$100', '100')).toBe(false);
    expect(quoteMatchesText('占比为 50 %', '50')).toBe(false);
    expect(quoteMatchesText('金额为1.5万元', '5万元')).toBe(false);
    expect(quoteMatchesText('金额为-5万元', '5万元')).toBe(false);
    expect(quoteMatchesText('编号为001.50', '1.50')).toBe(false);
    expect(quoteMatchesText('金额为 50 万元', '50')).toBe(true);
    expect(quoteMatchesText('条款（50）', '50')).toBe(true);
  });

  test('still matches equal numeric quotes across spacing and harmless punctuation', () => {
    expect(quoteMatchesText('必须为 -5 元。', '必须为-5元')).toBe(true);
    expect(quoteMatchesText('金额为 1,000 元。', '金额为1,000元')).toBe(true);
    expect(quoteMatchesText('预算为 $100。', '预算为$100')).toBe(true);
    expect(quoteMatchesText('占比为 50% 。', '占比为50%')).toBe(true);
    expect(quoteMatchesText('条款（1）应当遵守', '条款1应当遵守')).toBe(true);
    expect(quoteMatchesText('Values are 1.5 and 2,000.', 'values are 1.5 and 2,000')).toBe(true);
  });
});
