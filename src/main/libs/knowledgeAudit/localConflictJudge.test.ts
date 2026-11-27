import { describe, expect, test } from 'vitest';

import {
  KnowledgeRelationType,
  type LocalKnowledgeClaim,
  type LocalKnowledgeEvidence,
} from '../../../shared/knowledgeAudit/constants';
import { judgeClaimPair, normalizeClaimValue } from './localConflictJudge';

const evidence = (text: string): LocalKnowledgeEvidence[] => [
  {
    evidenceId: 'ev-1',
    fileId: 'file-x',
    text,
    evidenceType: 'body',
  },
];

const claim = (overrides: Partial<LocalKnowledgeClaim>): LocalKnowledgeClaim => ({
  claimId: 'claim-x',
  subject: '接口',
  predicate: '超时时间',
  value: 60,
  unit: '秒',
  polarity: 'positive',
  evidence: evidence('原文证据'),
  confidence: 0.6,
  ...overrides,
});

const side = (c: LocalKnowledgeClaim, fileName = 'doc.md', mtimeMs = 1_000) => ({
  claim: c,
  fileName,
  mtimeMs,
});

describe('normalizeClaimValue', () => {
  test('normalizes time units to milliseconds', () => {
    expect(normalizeClaimValue(60, '秒')).toEqual({ normalized: 60000, unit: 'ms' });
    expect(normalizeClaimValue(60000, '毫秒')).toEqual({ normalized: 60000, unit: 'ms' });
    expect(normalizeClaimValue(1, '分钟')).toEqual({ normalized: 60000, unit: 'ms' });
  });

  test('normalizes storage units to bytes', () => {
    expect(normalizeClaimValue(2, 'GB')).toEqual({ normalized: 2 * 1024 ** 3, unit: 'bytes' });
  });

  test('normalizes count units', () => {
    expect(normalizeClaimValue(3, '次')).toEqual({ normalized: 3, unit: 'count' });
    expect(normalizeClaimValue(5, '个')).toEqual({ normalized: 5, unit: 'count' });
  });

  test('keeps unknown units as-is', () => {
    expect(normalizeClaimValue(3, '批')).toEqual({ normalized: 3, unit: '批' });
  });
});

describe('judgeClaimPair — 规范值（normalized_value）', () => {
  test('treats "1 分钟" and "60 秒" as the same fact via the canonical value', () => {
    const left = claim({ value: 60, unit: '秒', normalizedValue: 60 });
    const right = claim({ value: 1, unit: '分钟', normalizedValue: 60 });

    const result = judgeClaimPair(side(left, 'a.md', 1000), side(right, 'b.md', 2000));

    expect(result.relationType).toBe(KnowledgeRelationType.SameFact);
  });

  test('flags a real conflict through canonical values even when the units differ', () => {
    const left = claim({ value: 60, unit: '秒', normalizedValue: 60 });
    const right = claim({ value: 2, unit: '分钟', normalizedValue: 120 });

    const result = judgeClaimPair(side(left, 'a.md', 1000), side(right, 'b.md', 2000));

    expect(result.relationType).toBe(KnowledgeRelationType.Contradicts);
  });

  test('falls back to unit normalization when the canonical value is absent', () => {
    const left = claim({ value: 60, unit: '秒' });
    const right = claim({ value: 1, unit: '分钟' });

    const result = judgeClaimPair(side(left, 'a.md', 1000), side(right, 'b.md', 2000));

    expect(result.relationType).toBe(KnowledgeRelationType.SameFact);
  });
});

describe('judgeClaimPair — 验收标准核心场景', () => {
  test('same subject/predicate/scope with different values → contradicts with high confidence', () => {
    const left = claim({ scope: ['生产环境'], value: 30, evidence: evidence('生产环境接口超时时间为30秒') });
    const right = claim({ scope: ['生产环境'], value: 60, evidence: evidence('生产环境接口超时时间为60秒') });

    const result = judgeClaimPair(side(left, 'a.md', 1000), side(right, 'b.md', 2000));

    expect(result.relationType).toBe(KnowledgeRelationType.Contradicts);
    expect(result.confidence).toBeGreaterThanOrEqual(0.85);
    expect(result.scopeOverlap).toBe(true);
    expect(result.recommendation).toBe('request_confirmation');
  });

  test('different scopes (dev vs prod) → complements, not contradicts', () => {
    const left = claim({ scope: ['开发环境'], value: 30 });
    const right = claim({ scope: ['生产环境'], value: 60 });

    const result = judgeClaimPair(side(left), side(right));

    expect(result.relationType).toBe(KnowledgeRelationType.Complements);
    expect(result.confidence).toBeLessThan(0.85);
  });

  test('equivalent normalized values → same_fact', () => {
    const left = claim({ value: 60, unit: '秒' });
    const right = claim({ value: 60000, unit: '毫秒' });

    const result = judgeClaimPair(side(left), side(right));

    expect(result.relationType).toBe(KnowledgeRelationType.SameFact);
  });

  test('identical values → same_fact', () => {
    const left = claim({ value: 60 });
    const right = claim({ value: 60 });

    const result = judgeClaimPair(side(left), side(right));

    expect(result.relationType).toBe(KnowledgeRelationType.SameFact);
  });

  test('identical file hash → same_fact at full confidence (问题5修复)', () => {
    const left = claim({ value: 60 });
    const right = claim({ value: 60 });

    const result = judgeClaimPair(
      { claim: left, fileName: 'a.md', fileHash: 'h1' },
      { claim: right, fileName: 'b.md', fileHash: 'h1' },
    );

    expect(result.relationType).toBe(KnowledgeRelationType.SameFact);
    expect(result.confidence).toBe(1);
    expect(result.reason).toContain('SHA-256');
  });

  test('same value + same scope + same polarity → 0.9; scope mismatch keeps 0.85', () => {
    const left = claim({ value: 60, scope: ['生产环境'], polarity: 'positive' });
    const right = claim({ value: 60, scope: ['生产环境'], polarity: 'positive' });

    const result = judgeClaimPair(side(left), side(right));
    expect(result.relationType).toBe(KnowledgeRelationType.SameFact);
    expect(result.confidence).toBeGreaterThanOrEqual(0.9);

    const scopedLeft = claim({ value: 60, scope: ['生产环境'] });
    const scopedRight = claim({ value: 60, scope: ['开发环境'] });
    const scopedResult = judgeClaimPair(side(scopedLeft), side(scopedRight));
    expect(scopedResult.relationType).toBe(KnowledgeRelationType.SameFact);
    expect(scopedResult.confidence).toBeLessThan(0.9);
  });

  test('opposite polarity on same subject/predicate → contradicts', () => {
    const left = claim({ predicate: '自动重试', value: '禁止', polarity: 'negative' });
    const right = claim({ predicate: '自动重试', value: '启用', polarity: 'positive' });

    const result = judgeClaimPair(side(left), side(right));

    expect(result.relationType).toBe(KnowledgeRelationType.Contradicts);
  });

  test('non-overlapping effective periods → supersedes (newer wins)', () => {
    const left = claim({
      value: 30,
      effectiveFrom: '2026-01-01',
      effectiveTo: '2026-06-30',
    });
    const right = claim({
      value: 60,
      effectiveFrom: '2026-07-01',
    });

    const result = judgeClaimPair(side(left, 'old.md', 1000), side(right, 'new.md', 2000));

    expect(result.relationType).toBe(KnowledgeRelationType.Supersedes);
    expect(result.timeOverlap).toBe('no');
  });

  test('supersedes without bilateral evidence degrades to uncertain (§8.3)', () => {
    const left = claim({ value: 30, effectiveFrom: '2026-01-01', effectiveTo: '2026-06-30', evidence: [] });
    const right = claim({ value: 60, effectiveFrom: '2026-07-01' });

    const result = judgeClaimPair(side(left, 'old.md', 1000), side(right, 'new.md', 2000));

    expect(result.relationType).toBe(KnowledgeRelationType.Uncertain);
    expect(result.recommendation).toBe('request_confirmation');
  });

  test('version signal wording prioritizes supersedes over contradicts', () => {
    const left = claim({ value: 30, status: undefined });
    const right = claim({ value: 60, status: 'version_signal', evidence: evidence('本版本替代旧版，超时时间调整为60秒') });

    const result = judgeClaimPair(side(left, 'v1.md', 1000), side(right, 'v2.md', 2000));

    expect(result.relationType).toBe(KnowledgeRelationType.Supersedes);
  });

  test('missing evidence on either side → uncertain regardless of rule confidence', () => {
    const left = claim({ scope: ['生产环境'], value: 30, evidence: [] });
    const right = claim({ scope: ['生产环境'], value: 60 });

    const result = judgeClaimPair(side(left), side(right));

    expect(result.relationType).toBe(KnowledgeRelationType.Uncertain);
  });

  test('different subjects but same predicate → related', () => {
    const left = claim({ subject: '接口', value: 30 });
    const right = claim({ subject: '网关', value: 60 });

    const result = judgeClaimPair(side(left), side(right));

    expect(result.relationType).toBe(KnowledgeRelationType.Related);
  });

  test('missing scope on both sides counts as overlapping scope', () => {
    const left = claim({ value: 30, scope: undefined });
    const right = claim({ value: 60, scope: undefined });

    const result = judgeClaimPair(side(left), side(right));

    expect(result.relationType).toBe(KnowledgeRelationType.Contradicts);
    expect(result.scopeOverlap).toBe(true);
  });
});

describe('judgeClaimPair — 误报收敛（精度优先）', () => {
  test('document metadata (publish date / version number) is not a conflict', () => {
    const publishLeft = claim({ subject: '产品', predicate: '发布日期', value: '2026-10-15' });
    const publishRight = claim({ subject: '产品', predicate: '发布日期', value: '2026-11-20' });
    expect(judgeClaimPair(side(publishLeft), side(publishRight)).relationType)
      .toBe(KnowledgeRelationType.Related);

    const versionLeft = claim({ subject: '产品', predicate: '版本号', value: 'v2.3.0' });
    const versionRight = claim({ subject: '产品', predicate: '版本号', value: 'v2.4.0' });
    expect(judgeClaimPair(side(versionLeft), side(versionRight)).relationType)
      .toBe(KnowledgeRelationType.Related);
  });

  test('config paths / identifiers are not conflicts', () => {
    const left = claim({
      subject: '产品级默认配置',
      predicate: '读取顺序',
      value: '环境变量 > settings.json > product.json（内置默认值）',
    });
    const right = claim({
      subject: '产品级默认配置',
      predicate: '读取顺序',
      value: '环境变量 ＞ settings.json > proauct.json（内置默认值）',
    });

    expect(judgeClaimPair(side(left), side(right)).relationType)
      .toBe(KnowledgeRelationType.Related);
  });

  test('free-text descriptions with different wording are complements, not conflicts', () => {
    const left = claim({ subject: '报销单', predicate: '审批流程', value: '直属主管审批，财务复核' });
    const right = claim({ subject: '报销单', predicate: '审批流程', value: '主管审批后财务打款' });

    const result = judgeClaimPair(side(left), side(right));

    expect(result.relationType).toBe(KnowledgeRelationType.Complements);
    expect(result.recommendation).toBe('none');
  });

  test('OCR-level typos in the same value are the same fact', () => {
    const left = claim({ predicate: '压缩模型', value: 'qwen3.6-flash' });
    const right = claim({ predicate: '压缩模型', value: 'qwen3.6-f1ash' });

    expect(judgeClaimPair(side(left), side(right)).relationType)
      .toBe(KnowledgeRelationType.SameFact);
  });

  test('date values that do not overlap are version evolution, not conflict', () => {
    const left = claim({ predicate: '上线时间', value: '2026-01-01', effectiveFrom: '2026-01-01', effectiveTo: '2026-06-30' });
    const right = claim({ predicate: '上线时间', value: '2026-07-01', effectiveFrom: '2026-07-01' });

    const result = judgeClaimPair(side(left), side(right));

    expect(result.relationType).toBe(KnowledgeRelationType.Supersedes);
  });

  test('a version number difference is recorded but does not block', () => {
    const left = claim({ subject: '接口', predicate: '接口版本', value: 'v1.0.0' });
    const right = claim({ subject: '接口', predicate: '接口版本', value: 'v2.0.0' });

    const result = judgeClaimPair(side(left), side(right));

    expect(result.relationType).toBe(KnowledgeRelationType.Uncertain);
    expect(result.confidence).toBeLessThan(0.65);
  });
});
