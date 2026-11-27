import { describe, expect, test } from 'vitest';

import { getDocxPageFallbackStyle } from './docxPagination';

describe('getDocxPageFallbackStyle', () => {
  test('uses A4 dimensions when the document does not declare a page size', () => {
    expect(getDocxPageFallbackStyle('', '')).toEqual({
      width: '794px',
      minHeight: '1123px',
    });
  });

  test('replaces unusable page dimensions', () => {
    expect(getDocxPageFallbackStyle('auto', '0px')).toEqual({
      width: '794px',
      minHeight: '1123px',
    });
  });

  test('preserves dimensions declared by the document', () => {
    expect(getDocxPageFallbackStyle('595.3pt', '841.9pt')).toEqual({});
    expect(getDocxPageFallbackStyle('816px', '1056px')).toEqual({});
  });

  test('only fills the missing dimension', () => {
    expect(getDocxPageFallbackStyle('595.3pt', '')).toEqual({ minHeight: '1123px' });
    expect(getDocxPageFallbackStyle('', '841.9pt')).toEqual({ width: '794px' });
  });
});
