import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  KnowledgeAuditErrorCode,
  type KnowledgeAuditJobDetail,
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
  type KnowledgeAuditUploadSelectionRequest,
  KnowledgeJudgeRecommendation,
  KnowledgeRelationType,
  type KnowledgeRelationView,
  type KnowledgeUploadBatchResult,
} from '../../../../shared/knowledgeAudit/constants';
import { KnowledgeAuditPanel } from './KnowledgeAuditPanel';

// Seed loaded jobs without mounting Electron; retain real React hooks and button handlers.
const state = vi.hoisted(() => ({
  jobs: [] as KnowledgeAuditJobDetail[],
  buttons: [] as React.ButtonHTMLAttributes<HTMLButtonElement>[],
}));
vi.mock('react/jsx-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react/jsx-runtime')>();
  const captureButton = (element: React.ReactElement) => {
    if (element.type === 'button') {
      state.buttons.push(element.props as React.ButtonHTMLAttributes<HTMLButtonElement>);
    }
    return element;
  };
  return {
    ...actual,
    jsx: (...args: Parameters<typeof actual.jsx>) => captureButton(actual.jsx(...args)),
    jsxs: (...args: Parameters<typeof actual.jsxs>) => captureButton(actual.jsxs(...args)),
  };
});
vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react/jsx-dev-runtime')>();
  return {
    ...actual,
    jsxDEV: (...args: Parameters<typeof actual.jsxDEV>) => {
      const element = actual.jsxDEV(...args);
      if (element.type === 'button') {
        state.buttons.push(element.props as React.ButtonHTMLAttributes<HTMLButtonElement>);
      }
      return element;
    },
  };
});
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) => actual.useState(Array.isArray(initial) ? state.jobs : initial),
  };
});
vi.mock('../../../services/i18n', () => ({
  i18nService: {
    t: (key: string) => [
      'knowledgeAuditAddToLocalDone',
      'knowledgeAuditAddToLocalPartialFail',
      'knowledgeAuditAddToLocalFilesMissing',
    ].includes(key) ? `${key}:{count}` : key,
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  state.buttons = [];
});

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
  test('new files and audit history do not display admission or history badges', () => {
    for (const rightIsHistory of [false, true]) {
      const html = render({ rightIsHistory });
      expect(html).not.toContain('knowledgeAuditSideCurrent');
      expect(html).not.toContain('knowledgeAuditHistoryDoc');
      expect(html).not.toContain('knowledgeAuditInLocalKnowledge');
    }
  });

  test.each([[true, false], [false, true], [true, true], [false, false]] as const)(
    'ignores former membership hints for A=%s B=%s',
    (leftInLocalKnowledge, rightInLocalKnowledge) => {
      const formerHints = { leftInLocalKnowledge, rightInLocalKnowledge };
      const html = render({ ...formerHints, rightIsHistory: true });
      expect(html).not.toContain('knowledgeAuditInLocalKnowledge');
      expect(html).not.toContain('knowledgeAuditSideCurrent');
      expect(html).not.toContain('knowledgeAuditHistoryDoc');
      expect(html).not.toContain('knowledgeAuditStatusUploaded');
      expect(html).toContain('08-project-plan-v2.md');
      expect(html).toContain('07-project-plan-v1.md');
    },
  );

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

const renderAdmission = (responses: KnowledgeUploadBatchResult[], selected = true) => {
  // All files passed auditing; the original disappears only when admission runs.
  state.jobs = responses.flatMap(({ batchId, results }) => results.map(({ fileId }) => ({
    jobId: fileId,
    batchId,
    fileName: `${fileId}.md`,
    sourceType: KnowledgeAuditSourceType.Manual,
    status: KnowledgeAuditStatus.ReadyForSelection,
    hasUnresolvedBlocking: false,
    selected,
    uploaded: false,
    createdAt: 1,
    updatedAt: 1,
    relations: [],
  })));
  state.buttons = [];
  const audit = {
    addToLocal: vi.fn(async ({ batchId }: KnowledgeAuditUploadSelectionRequest) => {
      const response = responses.find((item) => item.batchId === batchId);
      if (!response) throw new Error(`Unexpected batch: ${batchId}`);
      return response;
    }),
    selectUploads: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue([]),
  };
  const toasts: string[] = [];
  const onUploaded = vi.fn();
  vi.stubGlobal('window', {
    electron: { knowledgeAudit: audit },
    dispatchEvent: (event: CustomEvent<string>) => {
      toasts.push(event.detail);
      return true;
    },
  });
  renderToStaticMarkup(React.createElement(KnowledgeAuditPanel, { onUploaded }));
  return { audit, toasts, onUploaded };
};

const clickAdmissionButton = (title: string) => {
  const buttons = state.buttons.filter((button) => button.title === title);
  expect(buttons).toHaveLength(1);
  const button = buttons[0];
  expect(button.disabled).toBe(false);
  expect(button.onClick).toBeTypeOf('function');
  const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() };
  button.onClick?.(event as unknown as React.MouseEvent<HTMLButtonElement>);
  return event;
};

describe('local admission feedback', () => {
  test('selected documents reports a missing original instead of a generic admission failure', async () => {
    const { audit, toasts, onUploaded } = renderAdmission([{
      batchId: 'batch',
      results: [{ fileId: 'missing', ok: false, errorCode: KnowledgeAuditErrorCode.FileMissing }],
    }]);

    clickAdmissionButton('knowledgeAuditAddToLocalSelectedTooltip');
    // The refresh in finally signals that the asynchronous click handler has finished.
    await vi.waitFor(() => expect(audit.list).toHaveBeenCalledOnce());

    expect(audit.addToLocal).toHaveBeenCalledExactlyOnceWith({ batchId: 'batch', fileIds: ['missing'] });
    expect(toasts).toEqual(['knowledgeAuditAddToLocalFilesMissing:1']);
    expect(onUploaded).not.toHaveBeenCalled();
  });

  test('selected documents counts successes, missing files and other failures separately across batches, excluding skipped files', async () => {
    const { audit, toasts, onUploaded } = renderAdmission([
      {
        batchId: 'first-batch',
        results: [
          { fileId: 'added', ok: true, documentId: 'local-document' },
          { fileId: 'missing-first', ok: false, errorCode: KnowledgeAuditErrorCode.FileMissing },
          { fileId: 'skipped', ok: true, skipped: true },
        ],
      },
      {
        batchId: 'second-batch',
        results: [
          { fileId: 'missing-second', ok: false, errorCode: KnowledgeAuditErrorCode.FileMissing },
          { fileId: 'failed', ok: false, errorCode: KnowledgeAuditErrorCode.LocalAdmissionFailed },
        ],
      },
    ]);

    clickAdmissionButton('knowledgeAuditAddToLocalSelectedTooltip');
    await vi.waitFor(() => expect(audit.list).toHaveBeenCalledOnce());

    expect(audit.addToLocal).toHaveBeenCalledTimes(2);
    expect(audit.addToLocal).toHaveBeenCalledWith({
      batchId: 'first-batch', fileIds: ['added', 'missing-first', 'skipped'],
    });
    expect(audit.addToLocal).toHaveBeenCalledWith({
      batchId: 'second-batch', fileIds: ['missing-second', 'failed'],
    });
    expect(toasts).toHaveLength(3);
    expect(toasts).toEqual(expect.arrayContaining([
      'knowledgeAuditAddToLocalDone:1',
      'knowledgeAuditAddToLocalFilesMissing:2',
      'knowledgeAuditAddToLocalPartialFail:1',
    ]));
    expect(onUploaded).toHaveBeenCalledOnce();
  });

  test('per-file admission reports a missing original without generic failure or success feedback', async () => {
    const { audit, toasts, onUploaded } = renderAdmission([{
      batchId: 'batch',
      results: [{ fileId: 'missing', ok: false, errorCode: KnowledgeAuditErrorCode.FileMissing }],
    }], false);

    const event = clickAdmissionButton('knowledgeAuditAddToLocalOne');
    await vi.waitFor(() => expect(audit.list).toHaveBeenCalledOnce());

    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(audit.selectUploads).toHaveBeenCalledExactlyOnceWith({
      batchId: 'batch', selections: [{ jobId: 'missing', selected: true }],
    });
    expect(audit.addToLocal).toHaveBeenCalledExactlyOnceWith({ batchId: 'batch', fileIds: ['missing'] });
    expect(toasts).toEqual(['knowledgeAuditAddToLocalFilesMissing:1']);
    expect(onUploaded).not.toHaveBeenCalled();
  });
});
