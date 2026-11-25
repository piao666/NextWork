import { describe, expect, test } from 'vitest';

import {
  canonicalClaimText,
  ClaimValueKind,
  claimValueKind,
  documentEffectiveDate,
  isClaimDetailVariant,
  isGenericSubject,
  isIdentifierLikeValue,
  isNonComparableClaim,
  normalizeClaimText,
  textSimilarity,
  valuesComparable,
  valuesEquivalent,
} from './claimSemantics';

const claim = (overrides: Partial<{
  subject: string;
  predicate: string;
  value: string | number | boolean | null;
  unit?: string;
  normalizedValue?: string | number | boolean | null;
}>) => ({
  subject: '接口',
  predicate: '超时时间',
  value: 60,
  ...overrides,
});

describe('normalizeClaimText', () => {
  test('normalizes full-width punctuation, case and whitespace', () => {
    expect(normalizeClaimText('  Product.JSON ＞ settings（默认） '))
      .toBe('product.json > settings(默认)');
  });

  test('canonical text drops separators for typo/OCR comparison', () => {
    expect(canonicalClaimText('product.json')).toBe(canonicalClaimText('product json'));
    expect(canonicalClaimText('v2.3.0')).toBe(canonicalClaimText('v2-3-0'));
  });
});

describe('claimValueKind', () => {
  test('classifies comparable value shapes', () => {
    expect(claimValueKind(claim({ value: 60, unit: '秒' }))).toBe(ClaimValueKind.Number);
    expect(claimValueKind(claim({ value: '2026-11-12' }))).toBe(ClaimValueKind.Date);
    expect(claimValueKind(claim({ value: 'v2.3.0' }))).toBe(ClaimValueKind.Version);
    expect(claimValueKind(claim({ value: '已修复' }))).toBe(ClaimValueKind.Enum);
    expect(claimValueKind(claim({ value: '直属主管审批，财务复核' }))).toBe(ClaimValueKind.Text);
    expect(claimValueKind(claim({ value: 'product.json' }))).toBe(ClaimValueKind.Identifier);
  });
});

describe('identifier and metadata filtering', () => {
  test('detects config paths and URLs', () => {
    expect(isIdentifierLikeValue('环境变量 > settings.json > product.json')).toBe(true);
    expect(isIdentifierLikeValue('https://example.com/a')).toBe(true);
    expect(isIdentifierLikeValue('60 秒')).toBe(false);
    expect(isIdentifierLikeValue('容量 > 500')).toBe(false);
    expect(isIdentifierLikeValue('1/2')).toBe(false);
  });

  test('treats document metadata and config paths as non-comparable', () => {
    expect(isNonComparableClaim(claim({ predicate: '发布日期', value: '2026-11-20' }))).toBe(true);
    expect(isNonComparableClaim(claim({ predicate: '版本号', value: 'v2.4.0' }))).toBe(true);
    expect(isNonComparableClaim(claim({ subject: '最后更新', predicate: '时间', value: '2026-11-20' }))).toBe(true);
    expect(isNonComparableClaim(claim({ predicate: '读取顺序', value: '环境变量 > settings.json' }))).toBe(true);
    expect(isNonComparableClaim(claim({ subject: '环境变量 > settings.json', predicate: '默认值', value: 'product.json' }))).toBe(true);
    expect(isNonComparableClaim(claim({ predicate: '超时时间', value: 60 }))).toBe(false);
  });

  test('flags generic subjects used for document-level gating', () => {
    expect(isGenericSubject('系统')).toBe(true);
    expect(isGenericSubject('订单查询接口')).toBe(false);
  });
});

describe('valuesEquivalent', () => {
  test('normalizes units and separators', () => {
    expect(valuesEquivalent({ value: 60, unit: '秒' }, { value: 1, unit: '分钟' })).toBe(true);
    expect(valuesEquivalent({ value: 'product.json' }, { value: 'productjson' })).toBe(true);
  });

  test('tolerates OCR/typo differences but not changed numbers', () => {
    expect(valuesEquivalent({ value: 'proauctjson' }, { value: 'productjson' })).toBe(true);
    expect(valuesEquivalent({ value: 'qwen3.6-flash' }, { value: 'qwen3.5-flash' })).toBe(false);
    // 字母→数字的 OCR 混淆（l/1）仍是同一写法；纯数字变化（15/16）才是真实差异。
    expect(valuesEquivalent({ value: 'qwen3.6-flash' }, { value: 'qwen3.6-f1ash' })).toBe(true);
    expect(valuesEquivalent({ value: 'iPhone 15 Pro' }, { value: 'iPhone 16 Pro' })).toBe(false);
    expect(valuesEquivalent({ value: '已修复' }, { value: '未修复' })).toBe(false);
  });

  test('does not equate the same number with different units', () => {
    // 文本相等的捷径不得绕过单位：60 秒与 60 分钟、80% 与 80 个是不同取值。
    expect(valuesEquivalent({ value: 60, unit: '秒' }, { value: 60, unit: '分钟' })).toBe(false);
    expect(valuesEquivalent({ value: 80, unit: '%' }, { value: 80, unit: '个' })).toBe(false);
    // 真等价仍由归一化值判定（60 秒 == 1 分钟）。
    expect(valuesEquivalent({ value: 60, unit: '秒' }, { value: 1, unit: '分钟' })).toBe(true);
  });

  test('treats a more specific wording as the same fact but keeps negation', () => {
    expect(valuesEquivalent({ value: '必须' }, { value: '必须携带' })).toBe(true);
    expect(valuesEquivalent({ value: '启用' }, { value: '不启用' })).toBe(false);
    // 英文否定词按词边界识别，避免 another/know 误伤。
    expect(valuesEquivalent({ value: 'enabled' }, { value: 'not enabled' })).toBe(false);
    expect(valuesEquivalent({ value: 'another' }, { value: 'another one' })).toBe(true);
  });

  test('does not equate free-text descriptions', () => {
    expect(valuesEquivalent(
      { value: '直属主管审批，财务复核' },
      { value: '直属主管审批，财务复核后打款' },
    )).toBe(false);
  });
});

describe('valuesComparable', () => {
  test('compares same-kind values only', () => {
    expect(valuesComparable({ value: 30, unit: '秒' }, { value: 60, unit: '分钟' })).toBe(true);
    expect(valuesComparable({ value: 30, unit: '秒' }, { value: 500, unit: '次' })).toBe(false);
    expect(valuesComparable({ value: '已修复' }, { value: '已优化' })).toBe(true);
    expect(valuesComparable({ value: '直属主管审批，财务复核' }, { value: '财务复核' })).toBe(false);
    expect(valuesComparable({ value: 60 }, { value: '六十秒' })).toBe(false);
  });
});

describe('textSimilarity', () => {
  test('returns high similarity for one-character OCR differences', () => {
    expect(textSimilarity('proauctjson', 'productjson')).toBeGreaterThan(0.85);
    expect(textSimilarity('启用', '禁用')).toBeLessThan(0.85);
  });
});

describe('documentEffectiveDate', () => {
  test('reads the document-level effective date', () => {
    expect(documentEffectiveDate([
      claim({ subject: 'A口径', predicate: '生效日期', value: '2026-01-01', effectiveFrom: '2026-01-01' }),
      claim({ subject: '服务', predicate: '容量上限', value: 500, unit: '个' }),
    ])).toBe('2026-01-01');
  });

  test('ignores non-effective business dates', () => {
    expect(documentEffectiveDate([
      claim({ subject: '新产品A', predicate: '上线时间', value: '2026-12-01' }),
    ])).toBeUndefined();
  });
});

describe('isClaimDetailVariant', () => {
  test('a shorter fact set contained by a longer one is a detail variant', () => {
    expect(isClaimDetailVariant(
      [claim({ subject: '方案', predicate: '预算', value: 100, unit: '万' })],
      [
        claim({ subject: '方案', predicate: '预算', value: 100, unit: '万' }),
        claim({ subject: '方案', predicate: '周期', value: 6, unit: '月' }),
        claim({ subject: '方案', predicate: '负责人', value: '张三' }),
      ],
    )).toBe(true);
  });

  test('a contradictory shared fact is not a detail variant', () => {
    expect(isClaimDetailVariant(
      [claim({ subject: '接口', predicate: '超时时间', value: 30, unit: '秒' })],
      [
        claim({ subject: '接口', predicate: '超时时间', value: 60, unit: '秒' }),
        claim({ subject: '接口', predicate: '重试次数', value: 3, unit: '次' }),
      ],
    )).toBe(false);
  });

  test('unrelated fact sets are not detail variants', () => {
    expect(isClaimDetailVariant(
      [claim({ subject: '合同', predicate: '金额', value: 100, unit: '万' })],
      [claim({ subject: '接口', predicate: '超时时间', value: 60, unit: '秒' })],
    )).toBe(false);
  });
});

