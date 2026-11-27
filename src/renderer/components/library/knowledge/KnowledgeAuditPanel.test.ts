import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  KnowledgeAuditErrorCode,
  type KnowledgeAuditJobDetail,
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
  KnowledgeConflictKeepChoice,
  KnowledgeDecisionAction,
  KnowledgeJudgeRecommendation,
  KnowledgeRelationType,
  type KnowledgeRelationView,
} from '../../../../shared/knowledgeAudit/constants';
import { KnowledgeAuditPanel } from './KnowledgeAuditPanel';

vi.mock('./useTianwenAutoConflictCheck', () => ({
  useTianwenAutoConflictCheck: () => true,
}));

// Seed loaded jobs without mounting Electron; retain real React refs and button handlers.
const state = vi.hoisted(() => ({
  jobs: [] as KnowledgeAuditJobDetail[],
  mutating: false,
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
    useState: (initial: unknown) => actual.useState(
      Array.isArray(initial) ? state.jobs : typeof initial === 'boolean' ? state.mutating : initial,
    ),
  };
});
vi.mock('../../../services/i18n', () => ({
  i18nService: { t: (key: string) => key },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  state.buttons = [];
  state.mutating = false;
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

const makeJob = (overrides: Partial<KnowledgeAuditJobDetail> = {}): KnowledgeAuditJobDetail => ({
  jobId: 'v2', batchId: 'batch', fileName: relation.leftFileName,
  sourceType: KnowledgeAuditSourceType.Manual, status: KnowledgeAuditStatus.AwaitingReview,
  hasUnresolvedBlocking: true, selected: false, uploaded: false, createdAt: 1, updatedAt: 1,
  relations: [relation],
  ...overrides,
});

const renderPanel = (jobs = [makeJob()], showTitle = true) => {
  state.jobs = jobs;
  state.buttons = [];
  const audit = {
    resolve: vi.fn().mockResolvedValue({ success: true }),
    selectUploads: vi.fn(),
    addToLocal: vi.fn(),
    uploadSelected: vi.fn(),
    retry: vi.fn().mockResolvedValue({ success: true }),
    deleteJob: vi.fn().mockResolvedValue({ success: true }),
    list: vi.fn().mockResolvedValue([]),
    get: vi.fn().mockResolvedValue(null),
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
  const html = renderToStaticMarkup(React.createElement(KnowledgeAuditPanel, { onUploaded, showTitle }));
  return { audit, toasts, onUploaded, html };
};

const render = (overrides: Partial<KnowledgeRelationView> = {}): string => (
  renderPanel([makeJob({ relations: [{ ...relation, ...overrides }] })]).html
);

const click = (button: React.ButtonHTMLAttributes<HTMLButtonElement>) => {
  expect(button.disabled).toBe(false);
  expect(button.onClick).toBeTypeOf('function');
  button.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
};

const buttonWithTitle = (title: string, index = 0) => {
  const button = state.buttons.filter((item) => item.title === title)[index];
  expect(button).toBeDefined();
  return button;
};

const expectNoAdmissionCalls = (audit: ReturnType<typeof renderPanel>['audit']) => {
  expect(audit.selectUploads).not.toHaveBeenCalled();
  expect(audit.addToLocal).not.toHaveBeenCalled();
  expect(audit.uploadSelected).not.toHaveBeenCalled();
};

const expectNoChecklist = (html: string) => {
  expect(html).not.toContain('type="checkbox"');
  expect(html).not.toContain('knowledgeAuditCurrentBatch');
  expect(html).not.toContain('knowledgeAuditBatchHistory');
  expect(html).not.toContain('knowledgeAuditAddToLocalSelected');
  expect(html).not.toContain('knowledgeAuditAddToLocalOne');
  expect(html).not.toContain('knowledgeAuditDeleteSelected');
  expect(html).not.toContain('knowledgeAuditUploadSelected');
  expect(state.buttons.some((button) => button.children === 'knowledgeAuditAddToLocal')).toBe(false);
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

  test('keeps legacy resolved blocking relations visible for explicit keep confirmation', () => {
    const html = render({ resolved: true, resolvedAction: KnowledgeDecisionAction.KeepBoth });
    expect(html).toContain(originalA);
    expect(state.buttons).toHaveLength(4);
  });

  test.each(Object.values(KnowledgeConflictKeepChoice))('hides a resolved relation with keep choice %s', (keepChoice) => {
    const html = render({ resolved: true, keepChoice });
    expect(html).toBe('');
    expect(state.buttons).toHaveLength(0);
  });

  test('does not hide an unresolved relation just because a keep choice is present', () => {
    expect(render({ resolved: false, keepChoice: KnowledgeConflictKeepChoice.Both })).toContain(originalA);
  });

  test('never presents nonblocking relations as conflicts', () => {
    expect(render({ relationType: KnowledgeRelationType.Supports })).toBe('');
    expect(render({ relationType: KnowledgeRelationType.Uncertain, confidence: 0.1 })).toBe('');
  });

  test('duplicate relations show the duplicate detail instead of per-fact originals', () => {
    const html = render({
      relationType: KnowledgeRelationType.Duplicate,
      leftEvidence: [{ text: originalA }],
      rightEvidence: [{ text: originalB }],
    });
    expect(html).toContain('knowledgeAuditDuplicateDetail');
    // 文档重复是文档级冲突：不落入两侧事实原文的对比视图。
    expect(html).not.toContain(originalA);
    expect(html).not.toContain(originalB);
    expect(html).not.toContain('knowledgeAuditOriginalMissing');
    expect(html).toContain('08-project-plan-v2.md');
    expect(html).toContain('07-project-plan-v1.md');
    expect(state.buttons).toHaveLength(4);
  });
});

describe('atomic conflict choices', () => {
  test.each([
    [KnowledgeConflictKeepChoice.A, 'knowledgeAuditKeepDocATooltip', KnowledgeDecisionAction.SupersedesOld],
    [KnowledgeConflictKeepChoice.B, 'knowledgeAuditKeepDocBTooltip', KnowledgeDecisionAction.SupersedesOld],
    [KnowledgeConflictKeepChoice.Both, 'knowledgeAuditKeepAllTooltip', KnowledgeDecisionAction.KeepBoth],
    [KnowledgeConflictKeepChoice.None, 'knowledgeAuditKeepNoneTooltip', KnowledgeDecisionAction.Excluded],
  ] as const)('%s sends one atomic decision and refreshes local state only', async (choice, title, action) => {
    const { audit, onUploaded, html, toasts } = renderPanel();
    click(buttonWithTitle(title));
    await vi.waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
    expect(audit.resolve).toHaveBeenCalledExactlyOnceWith({ relationId: relation.relationId, choice, action });
    expect(audit.list).toHaveBeenCalledExactlyOnceWith({});
    expectNoAdmissionCalls(audit);
    expectNoChecklist(html);
    expect(toasts).toEqual([]);
  });

  test('blocks rapid duplicate and adjacent-card decisions and rejects stale callbacks after exclusion', async () => {
    const adjacent = { ...relation, relationId: 'adjacent', rightJobId: 'v3', rightFileName: 'third.md' };
    const { audit, onUploaded } = renderPanel([makeJob({ relations: [relation, adjacent] })]);
    let finish: (result: { success: boolean }) => void = () => undefined;
    audit.resolve.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const exclude = buttonWithTitle('knowledgeAuditKeepNoneTooltip');
    const keepAdjacent = buttonWithTitle('knowledgeAuditKeepAllTooltip', 1);
    click(exclude);
    click(exclude);
    click(keepAdjacent);
    expect(audit.resolve).toHaveBeenCalledOnce();
    expect(onUploaded).not.toHaveBeenCalled();
    finish({ success: true });
    await vi.waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
    // Even an old handler retained after refresh cannot resurrect a discarded document.
    click(keepAdjacent);
    click(exclude);
    expect(audit.resolve).toHaveBeenCalledOnce();
    expectNoAdmissionCalls(audit);
  });

  test('keeps choices locked until the post-decision refresh completes', async () => {
    const { audit, onUploaded } = renderPanel();
    let finishRefresh: (jobs: KnowledgeAuditJobDetail[]) => void = () => undefined;
    audit.list.mockReturnValue(new Promise((resolve) => { finishRefresh = resolve; }));
    const keep = buttonWithTitle('knowledgeAuditKeepAllTooltip');
    click(keep);
    await vi.waitFor(() => expect(audit.list).toHaveBeenCalledOnce());
    click(buttonWithTitle('knowledgeAuditKeepNoneTooltip'));
    expect(audit.resolve).toHaveBeenCalledOnce();
    expect(onUploaded).not.toHaveBeenCalled();
    finishRefresh([]);
    await vi.waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
  });

  test.each([
    KnowledgeAuditStatus.Pending,
    KnowledgeAuditStatus.Hashing,
    KnowledgeAuditStatus.Parsing,
    KnowledgeAuditStatus.Extracting,
    KnowledgeAuditStatus.Extracted,
    KnowledgeAuditStatus.Comparing,
  ])('disables choices when either involved job is %s, including direct handler invocation', (status) => {
    for (const jobId of [relation.jobId, relation.rightJobId]) {
      const involved = makeJob({ jobId, status, relations: [] });
      const { audit } = renderPanel([
        makeJob({ status: jobId === relation.jobId ? status : KnowledgeAuditStatus.AwaitingReview }),
        ...(jobId === relation.rightJobId ? [involved] : []),
      ]);
      expect(state.buttons).toHaveLength(4);
      expect(state.buttons.every((button) => button.disabled)).toBe(true);
      for (const button of state.buttons) {
        button.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
      }
      expect(audit.resolve).not.toHaveBeenCalled();
      expectNoAdmissionCalls(audit);
    }
  });

  test('unrelated batch progress does not disable a ready conflict', async () => {
    const { audit, onUploaded } = renderPanel([
      makeJob(),
      makeJob({ jobId: 'unrelated', batchId: 'other-batch', status: KnowledgeAuditStatus.Comparing, relations: [] }),
    ]);
    expect(state.buttons).toHaveLength(4);
    expect(state.buttons.every((button) => !button.disabled)).toBe(true);
    click(buttonWithTitle('knowledgeAuditKeepAllTooltip'));
    await vi.waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
    expect(audit.resolve).toHaveBeenCalledOnce();
  });

  test('only the conflict involving a busy job is disabled when several cards are visible', () => {
    renderPanel([
      makeJob(),
      makeJob({
        jobId: 'busy', batchId: 'other-batch', status: KnowledgeAuditStatus.Extracting,
        relations: [{ ...relation, relationId: 'busy-relation', jobId: 'busy', rightJobId: 'other' }],
      }),
    ]);
    expect(state.buttons).toHaveLength(8);
    expect(state.buttons.slice(0, 4).every((button) => !button.disabled)).toBe(true);
    expect(state.buttons.slice(4).every((button) => button.disabled)).toBe(true);
  });

  test('disables every choice button during a mutation', () => {
    state.mutating = true;
    renderPanel([makeJob({ relations: [relation, { ...relation, relationId: 'adjacent' }] })]);
    expect(state.buttons).toHaveLength(8);
    expect(state.buttons.every((button) => button.disabled)).toBe(true);
  });

  test('unsuccessful responses show localized feedback, do not admit, and release the guard for retry', async () => {
    const { audit, onUploaded, toasts } = renderPanel();
    audit.resolve.mockResolvedValueOnce({ success: false, message: 'internal diagnostic only' });
    const keep = buttonWithTitle('knowledgeAuditKeepDocATooltip');
    click(keep);
    await vi.waitFor(() => expect(toasts).toEqual(['knowledgeAuditRequestFailed']));
    expect(onUploaded).not.toHaveBeenCalled();
    expect(audit.list).not.toHaveBeenCalled();
    click(keep);
    await vi.waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
    expect(audit.resolve).toHaveBeenCalledTimes(2);
    expectNoAdmissionCalls(audit);
  });

  test('rejected requests show localized feedback without claiming success', async () => {
    const { audit, onUploaded, toasts } = renderPanel();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    audit.resolve.mockRejectedValue(new Error('transport failed'));
    click(buttonWithTitle('knowledgeAuditKeepDocBTooltip'));
    await vi.waitFor(() => expect(toasts).toEqual(['knowledgeAuditRequestFailed']));
    expect(onUploaded).not.toHaveBeenCalled();
    expectNoAdmissionCalls(audit);
  });
});

describe('exceptional diagnostics without a normal file list', () => {
  test('normal ready documents have no checklist or manual admission controls', () => {
    const { html } = renderPanel([makeJob({
      status: KnowledgeAuditStatus.ReadyForSelection, relations: [], hasUnresolvedBlocking: false, selected: true,
    })]);
    expect(html).toBe('');
    expectNoChecklist(html);
    expect(state.buttons).toHaveLength(0);
  });

  test('busy jobs show only a summary, never the normal filenames or checkboxes', () => {
    const { html } = renderPanel([makeJob({ status: KnowledgeAuditStatus.Comparing, relations: [] })]);
    expect(html).toContain('knowledgeAuditAnalyzing');
    expect(html).toContain('knowledgeAuditPhaseArbitrate');
    expect(html).toContain('role="progressbar"');
    expect(html).not.toContain(relation.leftFileName);
    expectNoChecklist(html);
    expect(state.buttons).toHaveLength(0);
  });

  test('showTitle=false hides the panel title but keeps the busy status', () => {
    const { html } = renderPanel([makeJob({ status: KnowledgeAuditStatus.Comparing, relations: [] })], false);
    expect(html).not.toContain('knowledgeAuditPanelTitle');
    expect(html).toContain('knowledgeAuditAnalyzing');
  });

  test.each([
    [KnowledgeAuditStatus.Failed, KnowledgeAuditErrorCode.ParseFailed, 'knowledgeAuditStatusFailed'],
    [KnowledgeAuditStatus.ReadyForSelection, KnowledgeAuditErrorCode.LocalAdmissionFailed, 'knowledgeAuditAddToLocalFailed'],
  ] as const)('%s with %s exposes retry and remove only', async (status, errorCode, errorKey) => {
    const { audit, onUploaded, html } = renderPanel([makeJob({ status, errorCode, relations: [] })]);
    expect(html).toContain(relation.leftFileName);
    expect(html).toContain(errorKey);
    expect(state.buttons.map((button) => button.children)).toEqual(['retry', 'knowledgeAuditRemovePending']);
    expectNoChecklist(html);
    click(state.buttons[0]);
    await vi.waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
    expect(audit.retry).toHaveBeenCalledExactlyOnceWith('v2');
    expectNoAdmissionCalls(audit);
  });

  test('truncated detection retains a warning and recheck/remove diagnostics without admission', async () => {
    const { audit, html } = renderPanel([makeJob({
      status: KnowledgeAuditStatus.ReadyForSelection, detectionTruncated: true,
      relations: [], hasUnresolvedBlocking: false,
    })]);
    expect(html).toContain('knowledgeAuditTruncated');
    expect(html).toContain('knowledgeAuditTruncatedTooltip');
    expect(state.buttons.map((button) => button.children)).toEqual(['knowledgeAuditRecheck', 'knowledgeAuditRemovePending']);
    expectNoChecklist(html);
    click(state.buttons[1]);
    await vi.waitFor(() => expect(audit.list).toHaveBeenCalledOnce());
    expect(audit.deleteJob).toHaveBeenCalledExactlyOnceWith('v2');
    expectNoAdmissionCalls(audit);
  });

  test('retry failures are localized without success feedback', async () => {
    const { audit, toasts, onUploaded } = renderPanel([makeJob({
      status: KnowledgeAuditStatus.ReadyForSelection, errorCode: KnowledgeAuditErrorCode.LocalAdmissionFailed,
      relations: [],
    })]);
    audit.retry.mockResolvedValue({ success: false });
    click(state.buttons[0]);
    await vi.waitFor(() => expect(toasts).toEqual(['knowledgeAuditRequestFailed']));
    expect(onUploaded).not.toHaveBeenCalled();
    expectNoAdmissionCalls(audit);
  });
});
