import { describe, expect, test } from 'vitest';

import {
  type LocalDocumentKnowledge,
  type LocalKnowledgeClaim,
} from '../../../shared/knowledgeAudit/constants';
import {
  type KnowledgeDocRef,
  matchCandidateClaimPairs,
  normalizeFileNameForRelation,
  scoreDocumentRelation,
} from './localKnowledgeMatcher';

const claim = (overrides: Partial<LocalKnowledgeClaim>): LocalKnowledgeClaim => ({
  claimId: 'claim-1',
  subject: '接口',
  predicate: '超时时间',
  value: 60,
  unit: '秒',
  polarity: 'positive',
  evidence: [{ evidenceId: 'ev-1', fileId: 'f', text: '原文', evidenceType: 'body' }],
  confidence: 0.6,
  ...overrides,
});

const knowledge = (claims: LocalKnowledgeClaim[], keywords: string[]): LocalDocumentKnowledge => ({
  fileId: 'f',
  summary: 'summary',
  keywords,
  entities: [],
  claims,
  extractionMode: 'rules',
  extractionConfidence: 0.6,
  extractedAt: 1,
});

const docRef = (overrides: Partial<KnowledgeDocRef>): KnowledgeDocRef => ({
  fileId: 'f',
  fileName: 'spec.md',
  filePath: '/tmp/spec.md',
  keywords: ['接口', '超时'],
  knowledge: knowledge([claim({})], ['接口', '超时']),
  isHistory: false,
  ...overrides,
});

describe('normalizeFileNameForRelation', () => {
  test('strips version tokens and extensions', () => {
    expect(normalizeFileNameForRelation('项目计划-v2.docx').base).toBe('项目计划');
    expect(normalizeFileNameForRelation('项目计划-v2.docx').versionToken).toBe('v2');
    expect(normalizeFileNameForRelation('项目计划v1.docx').base).toBe('项目计划');
    expect(normalizeFileNameForRelation('项目计划-修订版.docx').versionToken).toBe('修订版');
    expect(normalizeFileNameForRelation('项目计划.docx').base).toBe('项目计划');
  });
});

describe('scoreDocumentRelation', () => {
  test('same normalized base name with different version tokens scores high', () => {
    const a = docRef({ fileName: '项目计划-v1.docx' });
    const b = docRef({ fileName: '项目计划-v2.docx' });

    const score = scoreDocumentRelation(a, b);

    expect(score.score).toBeGreaterThanOrEqual(0.8);
    expect(score.signals).toContain('version_pair');
  });

  test('same path different hash signals same-path-relation', () => {
    const a = docRef({ filePath: '/docs/spec.md', fileName: 'spec.md' });
    const b = docRef({ filePath: '/docs/spec.md', fileName: 'spec.md' });

    const score = scoreDocumentRelation(a, b);

    expect(score.score).toBeGreaterThanOrEqual(0.6);
    expect(score.signals).toContain('same_normalized_name');
  });

  test('keyword overlap contributes to the score', () => {
    const a = docRef({ keywords: ['接口', '超时', '生产'] });
    const b = docRef({ keywords: ['接口', '超时', '部署'] });

    const score = scoreDocumentRelation(a, b);

    expect(score.score).toBeGreaterThan(0);
    expect(score.signals).toContain('keyword_overlap');
  });

  test('no overlap scores zero', () => {
    const a = docRef({ keywords: ['合同'], fileName: 'contract.md', filePath: '/docs/contract.md' });
    const b = docRef({ keywords: ['接口'], fileName: 'api.md', filePath: '/docs/api.md' });

    expect(scoreDocumentRelation(a, b).score).toBe(0);
  });
});

describe('matchCandidateClaimPairs', () => {
  test('pairs claims with same subject and predicate across documents', () => {
    const newDoc = docRef({
      fileId: 'new',
      knowledge: knowledge(
        [claim({ scope: ['生产环境'], value: 30, claimId: 'c-new' })],
        ['接口'],
      ),
    });
    const history = docRef({
      fileId: 'hist',
      isHistory: true,
      knowledge: knowledge(
        [claim({ scope: ['生产环境'], value: 60, claimId: 'c-hist' })],
        ['接口'],
      ),
    });

    const { pairs, truncated } = matchCandidateClaimPairs(newDoc, [history]);

    expect(pairs).toHaveLength(1);
    expect(pairs[0].left.claim.claimId).toBe('c-new');
    expect(pairs[0].right.claim.claimId).toBe('c-hist');
    expect(pairs[0].right.isHistory).toBe(true);
    expect(truncated).toBe(false);
  });

  test('different predicates do not pair', () => {
    const newDoc = docRef({
      fileId: 'new',
      knowledge: knowledge([claim({ predicate: '重试次数' })], []),
    });
    const history = docRef({
      fileId: 'hist',
      isHistory: true,
      knowledge: knowledge([claim({ predicate: '超时时间' })], []),
    });

    const { pairs, truncated } = matchCandidateClaimPairs(newDoc, [history]);

    expect(pairs).toHaveLength(0);
    expect(truncated).toBe(false);
  });

  test('caps candidate claims per claim', () => {
    const newDoc = docRef({
      knowledge: knowledge([claim({ claimId: 'c-new' })], []),
    });
    const historyDocs = Array.from({ length: 15 }, (_, i) =>
      docRef({
        fileId: `h-${i}`,
        isHistory: true,
        knowledge: knowledge([claim({ claimId: `c-${i}` })], []),
      }),
    );

    const { pairs, truncated } = matchCandidateClaimPairs(newDoc, historyDocs, {
      maxCandidateClaimsPerClaim: 10,
    });

    expect(pairs.length).toBeLessThanOrEqual(10);
    expect(truncated).toBe(true);
  });

  test('caps claim pairs per document pair and marks truncation', () => {
    const claims = Array.from({ length: 30 }, (_, i) =>
      claim({ claimId: `c-${i}`, subject: `s${i % 3}`, predicate: `p${i % 3}` }),
    );
    const newDoc = docRef({ fileId: 'new', knowledge: knowledge(claims, []) });
    const history = docRef({
      fileId: 'hist',
      isHistory: true,
      knowledge: knowledge(claims, []),
    });

    const { pairs, truncated } = matchCandidateClaimPairs(newDoc, [history], {
      maxClaimPairsPerDocumentPair: 20,
    });

    expect(pairs.length).toBeLessThanOrEqual(20);
    expect(truncated).toBe(true);
  });

  test('marks truncation when history document cap cuts eligible docs', () => {
    const newDoc = docRef({
      fileId: 'new',
      knowledge: knowledge([claim({ claimId: 'c-new' })], []),
    });
    const historyDocs = Array.from({ length: 15 }, (_, i) =>
      docRef({
        fileId: `h-${i}`,
        isHistory: true,
        knowledge: knowledge([claim({ claimId: `c-${i}` })], []),
      }),
    );

    const { pairs, truncated } = matchCandidateClaimPairs(newDoc, historyDocs, {
      maxHistoryDocumentsPerNewDocument: 10,
    });

    expect(pairs).toHaveLength(10);
    expect(truncated).toBe(true);
  });

  test('marks truncation when batch pair cap cuts remaining candidates', () => {
    const claims = Array.from({ length: 12 }, (_, i) =>
      claim({ claimId: `c-${i}`, subject: `s${i % 3}`, predicate: `p${i % 3}` }),
    );
    const newDoc = docRef({ fileId: 'new', knowledge: knowledge(claims, []) });
    const history = docRef({
      fileId: 'hist',
      isHistory: true,
      knowledge: knowledge(claims, []),
    });

    const { pairs, truncated } = matchCandidateClaimPairs(newDoc, [history], {
      maxJudgmentPairsPerBatch: 5,
    });

    expect(pairs).toHaveLength(5);
    expect(truncated).toBe(true);
  });

  test('excludes self comparison', () => {
    const d = docRef({ fileId: 'same' });
    const { pairs, truncated } = matchCandidateClaimPairs(d, [d]);
    expect(pairs).toHaveLength(0);
    expect(truncated).toBe(false);
  });
});
