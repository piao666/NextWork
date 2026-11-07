import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  type KnowledgeAuditJobDetail,
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
  KnowledgeJudgeRecommendation,
  KnowledgeRelationType,
  type KnowledgeRelationView,
} from '../../../../shared/knowledgeAudit/constants';
import { KnowledgeAuditPanel } from './KnowledgeAuditPanel';

// Seed the loaded job list for server-rendered presentation tests; IPC behavior is covered separately.
const state = vi.hoisted(() => ({ jobs: [] as KnowledgeAuditJobDetail[] }));
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) => actual.useState(Array.isArray(initial) ? state.jobs : initial),
  };
});
vi.mock('../../../services/i18n', () => ({ i18nService: { t: (key: string) => key } }));

const originalA = '因资源排期调整，项目上线时间调整为2026年12月15日';
const originalB = '项目上线时间为2026年12月1日';
const relation: KnowledgeRelationView = {
  relationId: 'relation', jobId: 'v2', leftFileName: '08-project-plan-v2.md',
  rightJobId: 'v1', rightFileName: '07-project-plan-v1.md', rightIsHistory: false,
  relationType: KnowledgeRelationType.Supersedes, confidence: 0.85, subject: '项目', predicate: '上线时间',
  leftValue: '2026-12-15', rightValue: '2026-12-01',
  leftEvidence: [{ text: originalA }], rightEvidence: [{ text: originalB }],
  reason: '内容包含明确的版本演进信号（替代/修订/以本版本为准）',
  recommendation: KnowledgeJudgeRecommendation.SuggestSupersedes, resolved: false,
};

const render = (overrides: Partial<KnowledgeRelationView> = {}): string => {
  const current = { ...relation, ...overrides };
  state.jobs = [{
    jobId: 'v2', batchId: 'batch', fileName: current.leftFileName,
    sourceType: KnowledgeAuditSourceType.Manual, status: KnowledgeAuditStatus.AwaitingReview,
    hasUnresolvedBlocking: true, selected: false, uploaded: false, createdAt: 1, updatedAt: 1,
    relations: [current],
  }];
  vi.stubGlobal('window', { electron: { knowledgeAudit: {} } });
  return renderToStaticMarkup(React.createElement(KnowledgeAuditPanel, { onUploaded: () => undefined }));
};

describe('conflict details presentation', () => {
  afterEach(() => vi.unstubAllGlobals());

  test('shows the two originals without relation type, confidence, rationale or extracted values', () => {
    const html = render();
    expect(html).toContain(originalA);
    expect(html).toContain(originalB);
    expect(html).toContain('08-project-plan-v2.md');
    expect(html).toContain('07-project-plan-v1.md');
    expect(html).not.toContain('knowledgeAuditRelationSupersedes');
    expect(html).not.toContain('knowledgeAuditConfidence');
    expect(html).not.toContain(relation.reason);
    expect(html).not.toContain('2026-12-15');
    expect(html).not.toContain('knowledgeAuditConflictTopic');
    expect(html).not.toContain('knowledgeAuditFactValueLabel');
    expect(html).toContain('knowledgeAuditKeepDocA');
    expect(html).toContain('knowledgeAuditKeepDocB');
  });

  test('keeps all supplied originals visible and wraps rather than truncating the text', () => {
    const html = render({ leftEvidence: [{ text: originalA }, { text: '补充原文二' }, { text: '补充原文三' }] });
    expect(html).toContain('补充原文三');
    expect(html).not.toMatch(/<li[^>]*class="[^"]*truncate/);
    expect(html).toContain('whitespace-pre-wrap');
  });

  test('never substitutes extracted judgments for missing original evidence', () => {
    const html = render({ leftEvidence: [], rightEvidence: [] });
    expect(html).not.toContain('2026-12-15');
    expect(html).not.toContain('2026-12-01');
    expect(html).toContain('knowledgeAuditOriginalMissing');
  });
});
