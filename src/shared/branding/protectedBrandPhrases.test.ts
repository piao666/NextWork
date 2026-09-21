import { describe, expect, test } from 'vitest';

import {
  collectProtectedBrandPhraseRanges,
  PROTECTED_BRAND_PHRASES,
  ProtectedBrandPhrase,
} from './protectedBrandPhrases';

describe('protectedBrandPhrases', () => {
  test('covers the built-in expert kit names used by the marketplace and tool display', () => {
    expect(PROTECTED_BRAND_PHRASES).toContain(ProtectedBrandPhrase.SkinKitZh);
    expect(PROTECTED_BRAND_PHRASES).toContain(ProtectedBrandPhrase.SkinKitEn);
    expect(ProtectedBrandPhrase.SkinKitZh).toBe('NextWork 外观定制');
    expect(ProtectedBrandPhrase.SkinKitEn).toBe('Customize NextWork');
  });

  test('finds every occurrence, case-insensitively', () => {
    const text = 'NextWork 外观定制 / nextwork 外观定制 / Customize NextWork';
    const ranges = collectProtectedBrandPhraseRanges(text).map(range => text.slice(range.start, range.end));

    expect(ranges).toEqual(['NextWork 外观定制', 'nextwork 外观定制', 'Customize NextWork']);
  });

  test('returns no ranges for unrelated text', () => {
    expect(collectProtectedBrandPhraseRanges('企业AI工作台 已为你生成皮肤')).toEqual([]);
    expect(collectProtectedBrandPhraseRanges('')).toEqual([]);
  });

  test('does not report overlapping matches twice', () => {
    const text = 'NextWork 外观定制';
    const ranges = collectProtectedBrandPhraseRanges(text);

    expect(ranges).toEqual([{ start: 0, end: text.length }]);
  });
});