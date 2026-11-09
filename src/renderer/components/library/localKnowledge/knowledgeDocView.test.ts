import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import {
  LocalKbDocOrigin,
  LocalKbDocStatus,
  type LocalKbDocument,
  LocalKbPlaceAction,
} from '../../../../shared/docClassify/constants';
import { KnowledgeAuditSourceType, KnowledgeAuditStatus } from '../../../../shared/knowledgeAudit/constants';
import type { TianwenKbDocument } from '../../../../shared/tianwen/constants';
import { i18nService } from '../../../services/i18n';
import {
  buildCloudRows,
  buildLocalRows,
  getFilterNodeKey,
  KnowledgeDocFilter,
  matchKnowledgeDocs,
  TianwenParseStatus,
} from './knowledgeDocMerge';
import KnowledgeDocTable, { type KnowledgeDocActions, KnowledgeDocViewMode } from './KnowledgeDocTable';
import {
  buildAllRows,
  buildKnowledgeDocView,
  countDocFilters,
  getKnowledgeDocViewKey,
  KnowledgeDocViewKind,
} from './knowledgeDocView';
import {
  buildLocalKbModel,
  LOCAL_KB_ALL_SELECTION,
  LocalKbNodeKind,
  type LocalKbSelection,
  normalizeLocalKbState,
} from './localKbModel';
import LocalKbTree from './LocalKbTree';
import { LocalKbLocationMode } from './localKbUi';

const t = (key: string): string => i18nService.t(key);
const noop = (): void => undefined;

const doc = (id: string, patch: Partial<LocalKbDocument> = {}): LocalKbDocument => ({
  id,
  name: `${id}.docx`,
  ext: 'docx',
  filePath: `/kb/${id}.docx`,
  sourcePath: `/src/${id}.docx`,
  mtimeMs: 1000,
  dateMs: 1000,
  sizeBytes: 100,
  addedAt: 1000,
  status: LocalKbDocStatus.Placed,
  eventId: 'E1',
  type: '',
  reason: '',
  suggestion: null,
  ...patch,
});

const cloud = (id: string, fileName: string, patch: Partial<TianwenKbDocument> = {}): TianwenKbDocument => ({
  id,
  title: fileName,
  file_name: fileName,
  file_size: 100,
  parse_status: TianwenParseStatus.Completed,
  ...patch,
});

const state = normalizeLocalKbState({
  categories: [{ id: 'cat-0', name: '项目' }],
  events: [
    { id: 'E1', name: '天问上线', desc: 'AI 写的介绍', categoryId: 'cat-0', direct: false },
    { id: 'E2', name: '周会', desc: '', categoryId: 'cat-0', direct: false },
  ],
  documents: [
    doc('a', { addedAt: 3000, origin: LocalKbDocOrigin.Agent }),
    doc('b', { addedAt: 1000 }),
    doc('c', { addedAt: 2000, eventId: 'E2' }),
    doc('p', {
      addedAt: 4000,
      eventId: null,
      status: LocalKbDocStatus.Pending,
      suggestion: { action: LocalKbPlaceAction.AutoPlace, eventId: 'E1', eventName: '天问上线', reason: '像', similarity: 0.5 },
    }),
    doc('n', { addedAt: 5000, eventId: null, status: LocalKbDocStatus.New }),
  ],
  organizedAt: 1,
});
const model = buildLocalKbModel(state);
// a.docx is parsed in Tianwen; web.md was uploaded on the web and has no local copy.
const cloudDocs = [
  cloud('t1', 'a.docx'),
  cloud('t2', 'web.md', { created_at: '1970-01-01T00:00:02.500Z' }),
];
const match = matchKnowledgeDocs(state.documents, cloudDocs, []);
const allRows = buildAllRows(model, match);

const viewOf = (filter: KnowledgeDocFilter | null, selection: LocalKbSelection = LOCAL_KB_ALL_SELECTION, query = '') => (
  buildKnowledgeDocView({ model, match, allRows, filter, selection, query })
);
const keys = (rows: Array<{ key: string }>): string[] => rows.map((row) => row.key);

describe('knowledge doc view', () => {
  test('全部文档 is flat: every document, cloud-only ones included, newest first', () => {
    expect(keys(allRows)).toEqual(['local:n', 'local:p', 'local:a', 'cloud:t2', 'local:c', 'local:b']);
    const view = viewOf(KnowledgeDocFilter.All);
    expect(view.kind).toBe(KnowledgeDocViewKind.All);
    expect(view.rows).toBe(allRows);
    expect(view.locationMode).toBe(LocalKbLocationMode.Full);
  });

  test('counts and the 已解析 / 未解析 filters', () => {
    expect(countDocFilters(allRows)).toEqual({ all: 6, parsed: 2, unparsed: 4 });
    expect(keys(viewOf(KnowledgeDocFilter.Parsed).rows)).toEqual(['local:a', 'cloud:t2']);
    expect(keys(viewOf(KnowledgeDocFilter.Unparsed).rows)).toEqual(['local:n', 'local:p', 'local:c', 'local:b']);
    expect(viewOf(KnowledgeDocFilter.Conflicts)).toMatchObject({ kind: KnowledgeDocViewKind.Conflicts, rows: [] });
  });

  test('a folder shows its own documents; a top entry wins over the remembered folder', () => {
    const category = viewOf(null, { kind: LocalKbNodeKind.Category, id: 'cat-0' });
    expect(category.kind).toBe(KnowledgeDocViewKind.Category);
    expect(category.locationMode).toBe(LocalKbLocationMode.EventOnly);
    expect(keys(category.rows).sort()).toEqual(['local:a', 'local:b', 'local:c']);

    const event = viewOf(null, { kind: LocalKbNodeKind.Event, id: 'E1' });
    expect(event).toMatchObject({ kind: KnowledgeDocViewKind.Event, id: 'E1', locationMode: LocalKbLocationMode.None });
    expect(keys(event.rows).sort()).toEqual(['local:a', 'local:b']);

    expect(viewOf(KnowledgeDocFilter.Parsed, { kind: LocalKbNodeKind.Event, id: 'E1' }).kind).toBe(KnowledgeDocViewKind.Parsed);
  });

  test('「待整理」 holds the unsure documents and the ones not placed yet; empty, it falls back to 全部文档', () => {
    const unsorted = viewOf(null, { kind: LocalKbNodeKind.Pending, id: null });
    expect(unsorted.kind).toBe(KnowledgeDocViewKind.Unsorted);
    expect(keys(unsorted.rows).sort()).toEqual(['local:n', 'local:p']);

    const sorted = normalizeLocalKbState({ ...state, documents: state.documents.filter((d) => d.eventId) });
    const sortedModel = buildLocalKbModel(sorted);
    const sortedMatch = matchKnowledgeDocs(sorted.documents, [], []);
    const fallback = buildKnowledgeDocView({
      model: sortedModel,
      match: sortedMatch,
      allRows: buildAllRows(sortedModel, sortedMatch),
      filter: null,
      selection: { kind: LocalKbNodeKind.Pending, id: null },
      query: '',
    });
    expect(fallback.kind).toBe(KnowledgeDocViewKind.All);
  });

  test('search covers the documents and the cloud-only ones', () => {
    const view = viewOf(KnowledgeDocFilter.Unparsed, LOCAL_KB_ALL_SELECTION, ' web ');
    expect(view.kind).toBe(KnowledgeDocViewKind.Search);
    expect(keys(view.rows)).toEqual(['cloud:t2']);
    expect(getKnowledgeDocViewKey(view, ' web ')).toBe('search::web');
    expect(getKnowledgeDocViewKey(viewOf(KnowledgeDocFilter.All), '')).not.toBe(
      getKnowledgeDocViewKey(viewOf(KnowledgeDocFilter.Parsed), ''),
    );
  });
});

describe('knowledge doc rendering', () => {
  const actions: KnowledgeDocActions = {
    onOpenLocal: noop,
    onReveal: noop,
    onMove: noop,
    onRemove: noop,
    onAccept: noop,
    onDeepProcess: noop,
    onOpenCloud: noop,
    onDeleteParse: noop,
  };

  test('tree: three filters and 冲突检查 on top, folders below with 「待整理」 last', () => {
    const html = renderToStaticMarkup(React.createElement(LocalKbTree, {
      tree: model.tree,
      totalCount: model.counts.documents,
      pendingCount: model.counts.pending,
      newCount: model.counts.newDocs,
      organized: true,
      selectionKey: getFilterNodeKey(KnowledgeDocFilter.Unparsed),
      collapsed: new Set<string>(),
      editingKey: null,
      busy: false,
      onSelect: noop,
      onToggle: noop,
      onStartRename: noop,
      onCommitRename: noop,
      onCancelRename: noop,
      filterNodes: [
        { key: getFilterNodeKey(KnowledgeDocFilter.All), label: t('localKbNodeAll'), count: 6, icon: () => null },
        { key: getFilterNodeKey(KnowledgeDocFilter.Parsed), label: t('knowledgeDocFilterParsed'), count: 2, icon: () => null },
        { key: getFilterNodeKey(KnowledgeDocFilter.Unparsed), label: t('knowledgeDocFilterUnparsed'), count: 4, icon: () => null },
        {
          key: getFilterNodeKey(KnowledgeDocFilter.Conflicts),
          label: t('knowledgeDocFilterConflicts'),
          count: 1,
          icon: () => null,
          attention: true,
        },
      ],
      onSelectFilter: noop,
      unsortedCount: 2,
      onCollapseAll: noop,
    }));
    expect(html).not.toContain(`>${t('localKbNodeNew')}<`);
    const order = [
      t('localKbNodeAll'),
      t('knowledgeDocFilterParsed'),
      t('knowledgeDocFilterUnparsed'),
      t('knowledgeDocFilterConflicts'),
      t('localKbCollapseAll'),
      '项目',
      '天问上线',
      t('localKbNodePending'),
    ].map((text) => html.indexOf(`>${text}<`));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    expect(html).not.toContain('AI 写的介绍');
    expect(html).toContain('text-amber-600');
  });

  test('tree hides 「待整理」 when nothing is in it', () => {
    const html = renderToStaticMarkup(React.createElement(LocalKbTree, {
      tree: model.tree,
      totalCount: 0,
      pendingCount: 0,
      newCount: 0,
      organized: true,
      selectionKey: '',
      collapsed: new Set<string>(['cat-0']),
      editingKey: null,
      busy: false,
      onSelect: noop,
      onToggle: noop,
      onStartRename: noop,
      onCommitRename: noop,
      onCancelRename: noop,
      filterNodes: [],
      onSelectFilter: noop,
      unsortedCount: 0,
      onCollapseAll: noop,
    }));
    expect(html).not.toContain(`>${t('localKbNodePending')}<`);
    expect(html).toContain(`>${t('localKbExpandAll')}<`);
    expect(html).not.toContain('天问上线');
  });

  test('list: no 来源 column, 加入时间, AI tag on agent documents only, four state words, check boxes', () => {
    const rows = [
      ...buildLocalRows(state.documents, matchKnowledgeDocs(state.documents, [cloud('t1', 'a.docx')], [{
        jobId: 'j', batchId: 'b', fileName: 'b.docx', sourceType: KnowledgeAuditSourceType.Manual,
        status: KnowledgeAuditStatus.AwaitingReview, hasUnresolvedBlocking: true, selected: false, uploaded: false,
        createdAt: 1, updatedAt: 1,
      }])),
      ...buildCloudRows([cloud('t9', 'web.md', { parse_status: TianwenParseStatus.Failed })]),
    ];
    const html = renderToStaticMarkup(React.createElement(KnowledgeDocTable, {
      title: t('localKbNodeAll'),
      hint: '',
      emptyText: '',
      rows,
      viewMode: KnowledgeDocViewMode.List,
      onViewModeChange: noop,
      refreshing: false,
      onRefresh: noop,
      getLocation: () => '',
      busy: false,
      revealLabel: t('localKbRevealFinder'),
      actions,
      selection: { checkedKeys: new Set(['local:b']), onToggle: noop, onToggleAll: noop },
      headerActions: React.createElement('button', { type: 'button' }, t('knowledgeDocParseAll')),
    }));
    expect(html).not.toContain(`>${t('tianwenKbColSource')}<`);
    expect(html).not.toContain(`>${t('tianwenKbColUpdated')}<`);
    expect(html).toContain(`>${t('knowledgeDocColAdded')}<`);
    expect(html.match(new RegExp(`>${t('knowledgeDocAiTag')}<`, 'g'))).toHaveLength(1);
    expect(html.indexOf(`>${t('knowledgeDocAiTag')}<`)).toBeGreaterThan(html.indexOf('>a.docx<'));
    expect(html.indexOf(`>${t('knowledgeDocAiTag')}<`)).toBeLessThan(html.indexOf('>b.docx<'));
    for (const key of ['knowledgeDocStateParsed', 'knowledgeDocStateParsing', 'knowledgeDocStateUnparsed', 'knowledgeDocStateFailed']) {
      expect(html).toContain(`>${t(key)}<`);
    }
    expect(html).toContain(t('knowledgeDocStatusReviewTip'));
    // One box per row plus select-all; the cloud-only row's box is disabled; b is checked.
    expect(html.match(/type="checkbox"/g)).toHaveLength(rows.length + 1);
    expect(html.match(/type="checkbox"[^>]*disabled=""/g)).toHaveLength(1);
    expect(html.match(/type="checkbox"[^>]*checked=""/g)).toHaveLength(1);
    expect(html).toContain(t('knowledgeDocParseAll'));
    expect(html).not.toContain('本地');
  });
});
