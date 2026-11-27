import { describe, expect, test, vi } from 'vitest';

import {
  KnowledgeExtractionMode,
  type LocalParsedDocument,
} from '../../../shared/knowledgeAudit/constants';
import type { KnowledgeExtractionModelClient } from './knowledgeExtractionModelClient';
import { ModelKnowledgeExtractor, RuleKnowledgeExtractor } from './knowledgeExtractor';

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

// ---------------------------------------------------------------------------
// ModelKnowledgeExtractor（LLM 提取，模型不可用时降级规则）
// ---------------------------------------------------------------------------

/** 假的模型客户端：可返回结果或 null，记录调用。 */
const fakeModelClient = (result: unknown) => {
  const calls: LocalParsedDocument[] = [];
  return {
    calls,
    client: {
      extract: async (document: LocalParsedDocument) => {
        calls.push(document);
        return result;
      },
    } as unknown as KnowledgeExtractionModelClient,
  };
};

const MODEL_KNOWLEDGE = {
  summary: '模型摘要',
  keywords: ['模型关键词'],
  entities: [{ name: '模型实体' }],
  claims: [
    {
      claimId: 'claim-llm-0',
      subject: '接口',
      predicate: '超时时间',
      value: 60,
      unit: '秒',
      polarity: 'positive' as const,
      evidence: [
        {
          evidenceId: 'ev-llm-0-0',
          fileId: 'file-1',
          text: '生产环境接口超时时间为60秒。',
          evidenceType: 'body' as const,
        },
      ],
      confidence: 0.9,
    },
  ],
  extractionConfidence: 0.9,
};

describe('ModelKnowledgeExtractor', () => {
  test('model 模式（缺省）产出模型结果并标注 model', async () => {
    const { client, calls } = fakeModelClient(MODEL_KNOWLEDGE);
    const extractor = new ModelKnowledgeExtractor({ modelClient: client });

    const knowledge = await extractor.extract({ document: doc('生产环境接口超时时间为60秒。') });

    expect(knowledge.extractionMode).toBe(KnowledgeExtractionMode.Model);
    expect(knowledge.summary).toBe('模型摘要');
    expect(knowledge.claims).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  test('无模型配置时降级规则并如实标注 rules', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const extractor = new ModelKnowledgeExtractor({ modelClient: null });

      const knowledge = await extractor.extract({ document: doc('生产环境接口超时时间为60秒。') });

      expect(knowledge.extractionMode).toBe(KnowledgeExtractionMode.Rules);
      expect(knowledge.claims.length).toBeGreaterThanOrEqual(1);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test('模型返回 null（超时/非 JSON）→ 降级规则且不虚标 model', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { client } = fakeModelClient(null);
      const extractor = new ModelKnowledgeExtractor({ modelClient: client });

      const knowledge = await extractor.extract({
        document: doc('生产环境接口超时时间为60秒。'),
        mode: KnowledgeExtractionMode.Model,
      });

      expect(knowledge.extractionMode).toBe(KnowledgeExtractionMode.Rules);
      expect(knowledge.claims.length).toBeGreaterThanOrEqual(1);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test('模型返回 0 条事实时用规则事实补齐，并如实标注 hybrid', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { client } = fakeModelClient({
        summary: '模型摘要',
        keywords: ['模型关键词'],
        entities: [],
        claims: [],
        extractionConfidence: 0,
      });
      const extractor = new ModelKnowledgeExtractor({ modelClient: client });

      const knowledge = await extractor.extract({
        document: doc('生产环境接口超时时间为60秒。'),
        mode: KnowledgeExtractionMode.Model,
      });

      expect(knowledge.extractionMode).toBe(KnowledgeExtractionMode.Hybrid);
      expect(knowledge.summary).toBe('模型摘要');
      expect(knowledge.claims.length).toBeGreaterThanOrEqual(1);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test('rules 模式直接走规则，不调用模型', async () => {
    const { client, calls } = fakeModelClient(MODEL_KNOWLEDGE);
    const extractor = new ModelKnowledgeExtractor({ modelClient: client });

    const knowledge = await extractor.extract({
      document: doc('生产环境接口超时时间为60秒。'),
      mode: KnowledgeExtractionMode.Rules,
    });

    expect(knowledge.extractionMode).toBe(KnowledgeExtractionMode.Rules);
    expect(calls).toHaveLength(0);
  });

  test('hybrid 模式合并规则与模型事实并标注 hybrid', async () => {
    const { client } = fakeModelClient({
      ...MODEL_KNOWLEDGE,
      // 模型补一条规则词典提不出的立场事实。
      claims: [
        ...MODEL_KNOWLEDGE.claims,
        {
          claimId: 'claim-llm-1',
          subject: '接口',
          predicate: '灰度发布策略',
          value: '分阶段放量',
          polarity: 'positive' as const,
          evidence: [
            {
              evidenceId: 'ev-llm-1-0',
              fileId: 'file-1',
              text: '生产环境接口超时时间为60秒。',
              evidenceType: 'body' as const,
            },
          ],
          confidence: 0.8,
        },
      ],
    });
    const extractor = new ModelKnowledgeExtractor({ modelClient: client });

    const knowledge = await extractor.extract({
      document: doc('生产环境接口超时时间为60秒。'),
      mode: KnowledgeExtractionMode.Hybrid,
    });

    expect(knowledge.extractionMode).toBe(KnowledgeExtractionMode.Hybrid);
    const predicates = knowledge.claims.map((claim) => claim.predicate);
    expect(predicates).toContain('超时时间');
    expect(predicates).toContain('灰度发布策略');
  });
});
