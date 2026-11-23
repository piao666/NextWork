import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test } from 'vitest';

import {
  LOCAL_KB_NEW_CATEGORY_ID,
  LocalKbDocStatus,
  type LocalKbDocument,
  type LocalKbJob,
  LocalKbJobKind,
  LocalKbJobStatus,
  LocalKbJobStep,
  LocalKbPlaceAction,
} from '../../../../shared/docClassify/constants';
import { i18nService } from '../../../services/i18n';
import LibraryLocalKnowledgeView from './LibraryLocalKnowledgeView';
import LocalKbDocList, { type LocalKbRowActions } from './LocalKbDocList';
import LocalKbJobCard from './LocalKbJobCard';
import { buildLocalKbModel, LocalKbNodeKind, normalizeLocalKbState } from './localKbModel';
import LocalKbMoveDialog from './LocalKbMoveDialog';
import LocalKbOrganizeReview from './LocalKbOrganizeReview';
import LocalKbToolbar from './LocalKbToolbar';
import LocalKbTree from './LocalKbTree';

const t = (key: string): string => i18nService.t(key);
const noop = (): void => undefined;

const doc = (id: string, patch: Partial<LocalKbDocument> = {}): LocalKbDocument => ({
  id,
  name: `${id}.docx`,
  ext: 'docx',
  filePath: `/kb/${id}.docx`,
  mtimeMs: new Date(2026, 2, 1).getTime(),
  dateMs: new Date(2026, 2, 1).getTime(),
  sizeBytes: 1,
  addedAt: 1,
  status: LocalKbDocStatus.Placed,
  eventId: null,
  type: '',
  reason: '',
  suggestion: null,
  ...patch,
});

const state = normalizeLocalKbState({
  categories: [{ id: 'cat-0', name: '项目' }, { id: LOCAL_KB_NEW_CATEGORY_ID, name: '' }],
  events: [
    { id: 'E1', name: '天问上线', desc: '上线准备', categoryId: 'cat-0', direct: false },
    { id: 'N1', name: '手动新建', desc: '', categoryId: LOCAL_KB_NEW_CATEGORY_ID, direct: false },
  ],
  documents: [
    doc('a', { eventId: 'E1', type: '方案', reason: '讲上线方案' }),
    doc('b', { eventId: 'E1', dateMs: new Date(2026, 2, 9).getTime() }),
    doc('c', { eventId: 'N1' }),
    doc('p', {
      status: LocalKbDocStatus.Pending,
      suggestion: { action: LocalKbPlaceAction.AutoPlace, eventId: 'E1', eventName: '天问上线', reason: '像', similarity: 0.5 },
    }),
  ],
  organizedAt: 1,
});
const model = buildLocalKbModel(state);

const actions: LocalKbRowActions = { onOpen: noop, onReveal: noop, onMove: noop, onRemove: noop, onAccept: noop };

const job = (patch: Partial<LocalKbJob>): LocalKbJob => ({
  kind: LocalKbJobKind.Organize,
  status: LocalKbJobStatus.Running,
  step: LocalKbJobStep.ReadText,
  detail: '',
  progress: null,
  startedAt: Date.now() - 5000,
  finishedAt: null,
  error: null,
  missingSourceCount: 0,
  ...patch,
});

describe('local knowledge views render', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  test('toolbar keeps 「一键整理」 available even after the first organize', () => {
    const html = renderToStaticMarkup(React.createElement(LocalKbToolbar, {
      busy: true,
      modelReady: true,
      documentCount: 4,
      onAdd: noop,
      onOrganize: noop,
      onRebuild: noop,
    }));
    expect(html).toContain(t('localKbAddFiles'));
    expect(html).toContain(t('localKbRebuild'));
    expect(html).toContain(t('localKbOrganize'));
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('aria-haspopup');
  });

  test('toolbar offers organize, disabled without a model', () => {
    const html = renderToStaticMarkup(React.createElement(LocalKbToolbar, {
      busy: false,
      modelReady: false,
      documentCount: 4,
      onAdd: noop,
      onOrganize: noop,
      onRebuild: noop,
    }));
    expect(html).toContain(t('localKbOrganize'));
    expect(html).toMatch(/disabled=""[^>]*title="[^"]*"/);
  });

  test('hides rebuild before the first organize', () => {
    const html = renderToStaticMarkup(React.createElement(LocalKbToolbar, {
      busy: false,
      modelReady: true,
      documentCount: 4,
      onAdd: noop,
      onOrganize: noop,
    }));
    expect(html).toContain(t('localKbOrganize'));
    expect(html).not.toContain(t('localKbRebuild'));
  });

  test('shows undo only when the last organize can be undone, disabled while a job runs', () => {
    const handlers = { onUndo: noop, onAccept: noop, onIgnore: noop };
    const hidden = renderToStaticMarkup(React.createElement(LocalKbOrganizeReview, { state, busy: false, ...handlers }));
    expect(hidden).toBe('');
    const visible = renderToStaticMarkup(React.createElement(LocalKbOrganizeReview, {
      state: normalizeLocalKbState({ ...state, canUndoOrganize: true }), busy: true, ...handlers,
    }));
    expect(visible).toContain(t('localKbUndoOrganize'));
    expect(visible).toMatch(/disabled=""/);
    expect(visible).not.toContain(t('localKbSplitSuggestions').replace('{count}', '0'));
  });

  test('shows the split suggestion entry and drops malformed suggestions', () => {
    const reviewState = normalizeLocalKbState({
      ...state,
      splitSuggestions: [
        { eventId: 'E1', parts: [
          { name: '第一期', desc: '', documentIds: ['a'], keepOriginal: false },
          { name: '天问上线', desc: '', documentIds: ['b'], keepOriginal: true },
        ] },
        { eventId: 'E2', parts: [{ name: '只有一份', desc: '', documentIds: ['c'], keepOriginal: false }] },
      ],
    });
    expect(reviewState.splitSuggestions.map((s) => s.eventId)).toEqual(['E1']);
    const html = renderToStaticMarkup(React.createElement(LocalKbOrganizeReview, {
      state: reviewState, busy: false, onUndo: noop, onAccept: noop, onIgnore: noop,
    }));
    expect(html).toContain(t('localKbSplitSuggestions').replace('{count}', '1'));
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain(t('localKbUndoOrganize'));
  });

  test('tree shows fixed nodes, categories and events with counts', () => {
    const html = renderToStaticMarkup(React.createElement(LocalKbTree, {
      tree: model.tree,
      totalCount: model.counts.documents,
      pendingCount: model.counts.pending,
      newCount: model.counts.newDocs,
      organized: true,
      selectionKey: 'event:E1',
      collapsed: new Set<string>(),
      editingKey: null,
      busy: false,
      onSelect: noop,
      onToggle: noop,
      onStartRename: noop,
      onCommitRename: noop,
      onCancelRename: noop,
    }));
    expect(html).toContain(t('localKbNodeAll'));
    expect(html).toContain(t('localKbNodePending'));
    expect(html).toContain('项目');
    expect(html).toContain('天问上线');
    expect(html).toContain(t('localKbNewCategory'));
    expect(html).toContain('aria-current="true"');
  });

  test('tree renders the rename input for the edited node', () => {
    const html = renderToStaticMarkup(React.createElement(LocalKbTree, {
      tree: model.tree,
      totalCount: 4,
      pendingCount: 1,
      newCount: 0,
      organized: true,
      selectionKey: 'all',
      collapsed: new Set<string>(),
      editingKey: 'category:cat-0',
      busy: false,
      onSelect: noop,
      onToggle: noop,
      onStartRename: noop,
      onCommitRename: noop,
      onCancelRename: noop,
    }));
    expect(html).toContain('value="项目"');
  });

  test('document list shows type, date, location, suggestion and menus', () => {
    const html = renderToStaticMarkup(React.createElement(LocalKbDocList, {
      title: '全部文档',
      description: '',
      countText: '4 篇',
      dateRangeText: '2026-03-01 – 2026-03-09',
      hint: '',
      emptyText: '',
      docs: model.documents,
      getLocation: (d: LocalKbDocument) => (d.eventId === 'E1' ? '项目 › 天问上线' : ''),
      busy: false,
      revealLabel: t('localKbRevealFinder'),
      actions,
    }));
    expect(html).toContain('方案');
    expect(html).toContain('2026-03-01');
    expect(html).toContain('项目 › 天问上线');
    expect(html).toContain(t('localKbSuggestPlace').replace('{name}', '天问上线'));
    expect(html).toContain(t('localKbAccept'));
    expect(html).toContain(t('localKbReason').replace('{reason}', '讲上线方案'));
    expect(html.match(/aria-haspopup="menu"/g)).toHaveLength(4);
  });

  test('job card shows progress, failure and cancellation', () => {
    const running = renderToStaticMarkup(React.createElement(LocalKbJobCard, {
      job: job({ detail: '41/230' }), cancelling: false, onCancel: noop, onRetry: noop, onDismiss: noop,
    }));
    expect(running).toContain('aria-valuenow="18"');
    expect(running).toContain(t('localKbStep_readText'));

    const failed = renderToStaticMarkup(React.createElement(LocalKbJobCard, {
      job: job({ status: LocalKbJobStatus.Failed, error: '网络超时' }),
      cancelling: false,
      onCancel: noop,
      onRetry: noop,
      onDismiss: noop,
    }));
    expect(failed).toContain('网络超时');
    expect(failed).toContain(t('retry'));

    const cancelled = renderToStaticMarkup(React.createElement(LocalKbJobCard, {
      job: job({ kind: LocalKbJobKind.Place, status: LocalKbJobStatus.Cancelled }),
      cancelling: false,
      onCancel: noop,
      onRetry: noop,
      onDismiss: noop,
    }));
    expect(cancelled).toContain(t('localKbJobCancelled_place'));
  });

  test('move dialog lists events and marks the current one', () => {
    const html = renderToStaticMarkup(React.createElement(LocalKbMoveDialog, {
      docs: [model.docById.get('a')!],
      model,
      onClose: noop,
      onMove: noop,
    }));
    expect(html).toContain('天问上线');
    expect(html).toContain('手动新建');
    expect(html).toContain(t('localKbMoveCurrent'));
  });

  test('move dialog for several documents marks a folder current only when all share it', () => {
    const shared = renderToStaticMarkup(React.createElement(LocalKbMoveDialog, {
      docs: [model.docById.get('a')!, model.docById.get('b')!],
      model,
      onClose: noop,
      onMove: noop,
    }));
    expect(shared).toContain(t('localKbMoveTitleMany').replace('{count}', '2'));
    expect(shared).toContain(t('localKbMoveCurrent'));

    const mixed = renderToStaticMarkup(React.createElement(LocalKbMoveDialog, {
      docs: [model.docById.get('a')!, model.docById.get('c')!],
      model,
      onClose: noop,
      onMove: noop,
    }));
    expect(mixed).not.toContain(t('localKbMoveCurrent'));
  });

  test('page renders while state is still loading', () => {
    (globalThis as { window?: unknown }).window = {
      electron: { platform: 'darwin', docClassify: {} },
    };
    const html = renderToStaticMarkup(React.createElement(LibraryLocalKnowledgeView));
    expect(html).toContain(t('localKbAddFiles'));
    expect(LocalKbNodeKind.All).toBe('all');
  });
});
