import { describe, expect, test, vi } from 'vitest';

import {
  KnowledgeExtractionMode,
  type LocalParsedDocument,
} from '../../../shared/knowledgeAudit/constants';
import { RuleKnowledgeExtractor } from './knowledgeExtractor';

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

describe('RuleKnowledgeExtractor', () => {
  test('rules 模式（缺省）产出规则提取结果', async () => {
    const extractor = new RuleKnowledgeExtractor();

    const knowledge = await extractor.extract({
      document: doc('生产环境接口超时时间为60秒。'),
    });

    expect(knowledge.extractionMode).toBe(KnowledgeExtractionMode.Rules);
    expect(knowledge.claims.length).toBeGreaterThanOrEqual(1);
    expect(knowledge.claims[0].evidence.length).toBeGreaterThan(0);
  });

  test('显式传 rules 模式行为一致', async () => {
    const extractor = new RuleKnowledgeExtractor();

    const knowledge = await extractor.extract({
      document: doc('生产环境接口超时时间为60秒。'),
      mode: KnowledgeExtractionMode.Rules,
    });

    expect(knowledge.extractionMode).toBe(KnowledgeExtractionMode.Rules);
    expect(knowledge.claims.length).toBeGreaterThanOrEqual(1);
  });

  test('model 模式未实现 → 降级规则并如实标注 extractionMode', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const extractor = new RuleKnowledgeExtractor();

      const knowledge = await extractor.extract({
        document: doc('生产环境接口超时时间为60秒。'),
        mode: KnowledgeExtractionMode.Model,
      });

      // 诚实降级（§18）：不虚标 model，仍标注 rules。
      expect(knowledge.extractionMode).toBe(KnowledgeExtractionMode.Rules);
      expect(knowledge.claims.length).toBeGreaterThanOrEqual(1);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test('hybrid 模式未实现 → 降级规则并如实标注 extractionMode', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const extractor = new RuleKnowledgeExtractor();

      const knowledge = await extractor.extract({
        document: doc('生产环境接口超时时间为60秒。'),
        mode: KnowledgeExtractionMode.Hybrid,
      });

      expect(knowledge.extractionMode).toBe(KnowledgeExtractionMode.Rules);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
