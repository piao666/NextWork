import { describe, expect, test } from 'vitest';

import { type LocalParsedDocument } from '../../../shared/knowledgeAudit/constants';
import {
  buildParagraphWindows,
  extractDocumentKnowledge,
  extractRuleClaims,
  LocalKnowledgeEntityType,
} from './localKnowledgeExtractor';

const doc = (text: string, overrides: Partial<LocalParsedDocument> = {}): LocalParsedDocument => ({
  fileId: 'file-1',
  filePath: '/tmp/spec.md',
  fileName: 'spec.md',
  fileHash: 'hash',
  extension: 'md',
  mimeType: 'text/markdown',
  text,
  sections: [],
  tables: [],
  parseCoverage: 1,
  warnings: [],
  ...overrides,
});

describe('extractRuleClaims', () => {
  test('extracts numeric claim with subject, predicate, value, unit and scope', () => {
    const claims = extractRuleClaims(doc('生产环境接口超时时间为60秒。'));

    expect(claims.length).toBeGreaterThanOrEqual(1);
    const claim = claims.find((c) => c.predicate === '超时时间');
    expect(claim).toBeDefined();
    expect(claim?.subject).toContain('接口');
    expect(claim?.value).toBe(60);
    expect(claim?.unit).toBe('秒');
    expect(claim?.scope).toContain('生产环境');
    expect(claim?.polarity).toBe('positive');
  });

  test('keeps dev and prod timeouts as separate scoped claims', () => {
    const claims = extractRuleClaims(
      doc('开发环境接口超时时间为30秒，生产环境接口超时时间为60秒。'),
    );

    const dev = claims.find((c) => c.scope?.includes('开发环境'));
    const prod = claims.find((c) => c.scope?.includes('生产环境'));
    expect(dev?.value).toBe(30);
    expect(prod?.value).toBe(60);
  });

  test('marks negative polarity for prohibition wording', () => {
    const claims = extractRuleClaims(doc('生产环境禁止启用自动重试功能。'));

    const claim = claims.find((c) => c.predicate === '自动重试');
    expect(claim).toBeDefined();
    expect(claim?.polarity).toBe('negative');
  });

  test('extracts effectiveFrom from a date claim', () => {
    const claims = extractRuleClaims(doc('新方案上线时间为2026年12月1日。'));

    const claim = claims.find((c) => c.predicate === '上线时间');
    expect(claim).toBeDefined();
    expect(claim?.effectiveFrom).toBe('2026-12-01');
    expect(claim?.value).toBe('2026-12-01');
  });

  test('flags version-transition wording as status signal', () => {
    const claims = extractRuleClaims(doc('本版本替代v1版本，以本版本为准。'));

    expect(claims.some((c) => c.status === 'version_signal')).toBe(true);
  });

  test('binds evidence quoting the source sentence', () => {
    const claims = extractRuleClaims(doc('生产环境接口超时时间为60秒。'));

    const claim = claims[0];
    expect(claim?.evidence.length).toBeGreaterThanOrEqual(1);
    expect(claim?.evidence[0].text).toContain('生产环境接口超时时间为60秒');
    expect(claim?.evidence[0].evidenceType).toBe('body');
    expect(claim?.evidence[0].fileId).toBe('file-1');
  });

  test('deduplicates identical subject+predicate+scope claims', () => {
    const claims = extractRuleClaims(
      doc('接口超时时间为60秒。\n接口超时时间为 60 秒。'),
    );

    const timeoutClaims = claims.filter((c) => c.predicate === '超时时间');
    expect(timeoutClaims).toHaveLength(1);
    // 合并后证据累加。
    expect(timeoutClaims[0].evidence.length).toBeGreaterThanOrEqual(2);
  });

  test('caps claims per document', () => {
    const text = Array.from({ length: 80 }, (_, i) => `参数${i}的值为${i}个单位。`).join('\n');
    const claims = extractRuleClaims(doc(text));

    expect(claims.length).toBeLessThanOrEqual(50);
  });
});

describe('buildParagraphWindows', () => {
  test('splits long text into bounded windows with overlap', () => {
    const text = 'x'.repeat(5000);
    const windows = buildParagraphWindows(text);

    expect(windows.length).toBeGreaterThan(1);
    for (const window of windows) {
      expect(window.text.length).toBeLessThanOrEqual(3500);
      expect(window.startOffset).toBeGreaterThanOrEqual(0);
      expect(window.endOffset).toBeLessThanOrEqual(text.length);
      expect(text.slice(window.startOffset, window.endOffset)).toBe(window.text);
    }
  });

  test('keeps short text as a single window', () => {
    const windows = buildParagraphWindows('短文本');

    expect(windows).toHaveLength(1);
    expect(windows[0].text).toBe('短文本');
  });

  test('respects the window count cap', () => {
    const text = 'y'.repeat(5000 * 100);
    const windows = buildParagraphWindows(text);

    expect(windows.length).toBeLessThanOrEqual(80);
  });
});

describe('extractDocumentKnowledge', () => {
  test('produces summary, keywords and rule-mode metadata', () => {
    const knowledge = extractDocumentKnowledge(
      doc('# 接口规范\n\n生产环境接口超时时间为60秒。'),
    );

    expect(knowledge.fileId).toBe('file-1');
    expect(knowledge.summary.length).toBeGreaterThan(0);
    expect(knowledge.summary).toContain('接口规范');
    expect(knowledge.keywords.length).toBeGreaterThan(0);
    expect(knowledge.extractionMode).toBe('rules');
    expect(knowledge.extractionConfidence).toBeGreaterThan(0);
    expect(knowledge.claims.length).toBeGreaterThanOrEqual(1);
    expect(knowledge.extractedAt).toBeGreaterThan(0);
  });

  test('summary reflects low coverage as incomplete', () => {
    const knowledge = extractDocumentKnowledge(
      doc('', { parseCoverage: 0 }),
    );

    expect(knowledge.extractionConfidence).toBeLessThan(0.5);
  });
});

describe('extractDocumentKnowledge entities', () => {
  test('promotes a subject shared by multiple claims to a subject entity', () => {
    const knowledge = extractDocumentKnowledge(
      doc('接口超时时间为60秒。\n接口最大连接数为100个。'),
    );

    expect(knowledge.claims.length).toBeGreaterThanOrEqual(2);
    expect(knowledge.entities).toContainEqual({
      name: '接口',
      type: LocalKnowledgeEntityType.Subject,
    });
  });

  test('falls back to top keywords when no subject spans multiple claims', () => {
    const knowledge = extractDocumentKnowledge(
      doc('# 接口规范\n\n接口超时时间为60秒。'),
    );

    expect(knowledge.claims).toHaveLength(1);
    expect(knowledge.entities.length).toBeGreaterThan(0);
    expect(knowledge.entities.length).toBeLessThanOrEqual(3);
    for (const entity of knowledge.entities) {
      expect(entity.type).toBe(LocalKnowledgeEntityType.Keyword);
      expect(knowledge.keywords).toContain(entity.name);
    }
  });

  test('deduplicates entities by name', () => {
    const knowledge = extractDocumentKnowledge(
      doc('接口超时时间为60秒。\n接口重试次数为3次。\n接口并发数为10。'),
    );

    const names = knowledge.entities.map((entity) => entity.name);
    expect(names).toContain('接口');
    expect(names.filter((name) => name === '接口')).toHaveLength(1);
    expect(new Set(names).size).toBe(names.length);
  });
});
