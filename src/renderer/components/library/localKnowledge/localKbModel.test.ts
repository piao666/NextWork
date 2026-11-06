import { describe, expect, test } from 'vitest';

import {
  LOCAL_KB_NEW_CATEGORY_ID,
  LocalKbDocStatus,
  type LocalKbDocument,
  type LocalKbJob,
  LocalKbJobKind,
  LocalKbJobStatus,
  LocalKbJobStep,
  LocalKbPlaceAction,
  type LocalKbState,
} from '../../../../shared/docClassify/constants';
import {
  buildLocalKbModel,
  canCreateEvent,
  formatDateRange,
  formatLocalKbDate,
  formatLocalKbDateTime,
  getDateRange,
  getDocDate,
  getDocLocation,
  getJobProgress,
  getSelectionDocuments,
  getSelectionKey,
  listMoveTargets,
  LOCAL_KB_ALL_SELECTION,
  LocalKbLocationKind,
  LocalKbNodeKind,
  normalizeLocalKbState,
  resolveSelection,
  resolveSuggestionTarget,
  searchDocuments,
  splitDuration,
  summarizePlacement,
} from './localKbModel';

const day = (y: number, m: number, d: number): number => new Date(y, m - 1, d, 10).getTime();

const doc = (id: string, patch: Partial<LocalKbDocument> = {}): LocalKbDocument => ({
  id,
  name: `${id}.docx`,
  ext: 'docx',
  filePath: `/kb/${id}.docx`,
  sourcePath: `/src/${id}.docx`,
  mtimeMs: day(2026, 1, 1),
  dateMs: day(2026, 1, 1),
  sizeBytes: 100,
  addedAt: day(2026, 1, 1),
  status: LocalKbDocStatus.Placed,
  eventId: null,
  type: '',
  reason: '',
  suggestion: null,
  ...patch,
});

const baseState = (): LocalKbState => normalizeLocalKbState({
  categories: [
    { id: 'cat-0', name: '项目' },
    { id: 'cat-1', name: '会议' },
  ],
  events: [
    { id: 'E1', name: '天问上线', desc: '天问 2.0 上线准备', categoryId: 'cat-0', direct: false },
    { id: 'E2', name: '单篇的事', desc: '', categoryId: 'cat-0', direct: true },
    { id: 'E3', name: '周会', desc: '', categoryId: 'cat-1', direct: false },
    { id: 'E4', name: '空的事', desc: '', categoryId: 'cat-1', direct: false },
    { id: 'N1', name: '手动新建', desc: '', categoryId: LOCAL_KB_NEW_CATEGORY_ID, direct: false },
  ],
  documents: [
    doc('a', { eventId: 'E1', dateMs: day(2026, 3, 5), name: '天问方案.docx' }),
    doc('b', { eventId: 'E1', dateMs: day(2026, 3, 1), name: '天问需求.pdf' }),
    doc('c', { eventId: 'E2', dateMs: day(2026, 2, 1), name: '预算表.xlsx' }),
    doc('d', { eventId: 'E3', dateMs: day(2026, 4, 1), name: '周会纪要 0401.md', status: LocalKbDocStatus.Manual }),
    doc('e', { eventId: 'N1', dateMs: day(2026, 5, 1) }),
    doc('n1', { status: LocalKbDocStatus.New, dateMs: day(2026, 6, 1), name: '新文档.txt' }),
    doc('p1', {
      status: LocalKbDocStatus.Pending,
      dateMs: day(2026, 6, 2),
      suggestion: {
        action: LocalKbPlaceAction.AutoPlace, eventId: 'E3', eventName: '周会', reason: '像周会', similarity: 0.6,
      },
    }),
    doc('orphan', { eventId: 'GONE' }),
  ],
  organizedAt: day(2026, 3, 10),
  job: null,
});

describe('normalizeLocalKbState', () => {
  test('fills fields the backend has not sent yet', () => {
    const state = normalizeLocalKbState({
      documents: [{ id: 'x', name: 'x.pdf', mtimeMs: 1000, status: LocalKbDocStatus.Placed } as LocalKbDocument],
      events: [{ id: 'E', name: 'e', categoryId: 'c' } as never],
    });
    expect(state.settings).toEqual({ autoSync: false, autoPlace: false });
    expect(state.categories).toEqual([]);
    expect(state.organizedAt).toBeNull();
    expect(state.job).toBeNull();
    expect(state.documents[0]).toMatchObject({ dateMs: 1000, type: '', reason: '', suggestion: null, eventId: null });
    expect(state.events[0]).toMatchObject({ desc: '', direct: false });
  });

  test('handles null and partial jobs', () => {
    expect(normalizeLocalKbState(null).documents).toEqual([]);
    const state = normalizeLocalKbState({
      job: { kind: LocalKbJobKind.Place, status: LocalKbJobStatus.Running, startedAt: 5 } as LocalKbJob,
    });
    expect(state.job).toMatchObject({ step: null, detail: '', progress: null, finishedAt: null, error: null });
    expect(normalizeLocalKbState({ job: { status: 'weird' } as never }).job).toBeNull();
  });

  test('keeps partial settings', () => {
    const state = normalizeLocalKbState({ settings: { autoSync: true } as never });
    expect(state.settings).toEqual({ autoSync: true, autoPlace: false });
  });
});

describe('buildLocalKbModel', () => {
  test('builds categories with event nodes and direct documents', () => {
    const model = buildLocalKbModel(baseState());
    expect(model.tree.map((c) => [c.id, c.count, c.directCount])).toEqual([
      ['cat-0', 3, 1],
      ['cat-1', 1, 0],
      [LOCAL_KB_NEW_CATEGORY_ID, 1, 0],
    ]);
    expect(model.tree[0].events).toEqual([{ id: 'E1', name: '天问上线', desc: '天问 2.0 上线准备', count: 2 }]);
    expect(model.tree[1].events.map((e) => e.id)).toEqual(['E3']);
    expect(model.tree[2].name).toBe('');
  });

  test('counts documents, categories and events with documents', () => {
    const { counts } = buildLocalKbModel(baseState());
    expect(counts).toEqual({ documents: 8, categories: 3, events: 4, newDocs: 1, pending: 1 });
  });

  test('shows a direct event as its own node once it has two documents', () => {
    const state = baseState();
    state.documents.push(doc('c2', { eventId: 'E2' }));
    const model = buildLocalKbModel(state);
    expect(model.tree[0].events.map((e) => e.id)).toEqual(['E1', 'E2']);
    expect(model.tree[0].directCount).toBe(0);
  });

  test('never places new or pending documents even with an eventId', () => {
    const state = baseState();
    state.documents.push(doc('p2', { status: LocalKbDocStatus.Pending, eventId: 'E1' }));
    const model = buildLocalKbModel(state);
    expect(model.docsByEvent.get('E1')?.map((d) => d.id)).toEqual(['b', 'a']);
    expect(model.counts.pending).toBe(2);
  });
});

describe('selection', () => {
  test('lists event documents by date and other nodes newest first', () => {
    const model = buildLocalKbModel(baseState());
    expect(getSelectionDocuments(model, { kind: LocalKbNodeKind.Event, id: 'E1' }).map((d) => d.id)).toEqual(['b', 'a']);
    expect(getSelectionDocuments(model, { kind: LocalKbNodeKind.Category, id: 'cat-0' }).map((d) => d.id))
      .toEqual(['a', 'b', 'c']);
    expect(getSelectionDocuments(model, LOCAL_KB_ALL_SELECTION).map((d) => d.id)[0]).toBe('p1');
    expect(getSelectionDocuments(model, { kind: LocalKbNodeKind.Pending, id: null }).map((d) => d.id)).toEqual(['p1']);
    expect(getSelectionDocuments(model, { kind: LocalKbNodeKind.New, id: null }).map((d) => d.id)).toEqual(['n1']);
  });

  test('falls back to all documents when the node disappeared', () => {
    const model = buildLocalKbModel(baseState());
    expect(resolveSelection(model, { kind: LocalKbNodeKind.Event, id: 'E4' })).toBe(LOCAL_KB_ALL_SELECTION);
    expect(resolveSelection(model, { kind: LocalKbNodeKind.Event, id: 'E2' })).toBe(LOCAL_KB_ALL_SELECTION);
    expect(resolveSelection(model, { kind: LocalKbNodeKind.Category, id: 'gone' })).toBe(LOCAL_KB_ALL_SELECTION);
    const keep = { kind: LocalKbNodeKind.Category, id: 'cat-1' };
    expect(resolveSelection(model, keep)).toBe(keep);
  });

  test('encodes selection keys', () => {
    expect(getSelectionKey(LOCAL_KB_ALL_SELECTION)).toBe('all');
    expect(getSelectionKey({ kind: LocalKbNodeKind.Event, id: 'E1' })).toBe('event:E1');
  });
});

describe('getDocLocation', () => {
  test('reports category and event, or the unplaced state', () => {
    const model = buildLocalKbModel(baseState());
    expect(getDocLocation(model, model.docById.get('a')!)).toMatchObject({
      kind: LocalKbLocationKind.Placed, categoryName: '项目', eventName: '天问上线',
    });
    expect(getDocLocation(model, model.docById.get('p1')!).kind).toBe(LocalKbLocationKind.Pending);
    expect(getDocLocation(model, model.docById.get('n1')!).kind).toBe(LocalKbLocationKind.New);
    expect(getDocLocation(model, model.docById.get('orphan')!).kind).toBe(LocalKbLocationKind.None);
  });
});

describe('searchDocuments', () => {
  test('matches every term in the file name, case-insensitively', () => {
    const { documents } = baseState();
    expect(searchDocuments(documents, '天问').map((d) => d.id)).toEqual(['a', 'b']);
    expect(searchDocuments(documents, '周会 0401').map((d) => d.id)).toEqual(['d']);
    expect(searchDocuments(documents, 'XLSX').map((d) => d.id)).toEqual(['c']);
    expect(searchDocuments(documents, '   ')).toEqual([]);
    expect(searchDocuments(documents, '不存在')).toEqual([]);
  });

  test('stays fast on a few hundred documents', () => {
    const many = Array.from({ length: 1000 }, (_, i) => doc(`d${i}`, { name: `文档 ${i}.pdf`, dateMs: i + 1 }));
    const started = performance.now();
    const result = searchDocuments(many, '文档 99');
    expect(performance.now() - started).toBeLessThan(50);
    expect(result.map((d) => d.name)).toContain('文档 99.pdf');
  });
});

describe('dates', () => {
  test('formats local dates', () => {
    expect(formatLocalKbDate(new Date(2026, 0, 5, 23, 59).getTime())).toBe('2026-01-05');
    expect(formatLocalKbDateTime(new Date(2026, 10, 4, 9, 7).getTime())).toBe('2026-11-04 09:07');
    expect(formatLocalKbDate(0)).toBe('');
    expect(formatLocalKbDate(Number.NaN)).toBe('');
  });

  test('falls back to the modified time', () => {
    expect(getDocDate(doc('x', { dateMs: 0, mtimeMs: 42 }))).toBe(42);
    expect(getDocDate(doc('x', { dateMs: 7, mtimeMs: 42 }))).toBe(7);
  });

  test('computes and formats the date range', () => {
    const model = buildLocalKbModel(baseState());
    const range = getDateRange(model.docsByEvent.get('E1')!);
    expect(formatDateRange(range)).toBe('2026-03-01 – 2026-03-05');
    expect(formatDateRange(getDateRange([doc('x', { dateMs: day(2026, 3, 1) })]))).toBe('2026-03-01');
    expect(getDateRange([])).toBeNull();
    expect(formatDateRange(null)).toBe('');
  });

  test('splits durations', () => {
    expect(splitDuration(45_400)).toEqual({ hours: 0, minutes: 0, seconds: 45 });
    expect(splitDuration(192_000)).toEqual({ hours: 0, minutes: 3, seconds: 12 });
    expect(splitDuration(3_725_000)).toEqual({ hours: 1, minutes: 2, seconds: 5 });
    expect(splitDuration(-5)).toEqual({ hours: 0, minutes: 0, seconds: 0 });
  });
});

describe('move targets', () => {
  test('lists every event with documents in tree order and filters by name', () => {
    const model = buildLocalKbModel(baseState());
    expect(listMoveTargets(model, '').map((t) => t.eventId)).toEqual(['E1', 'E2', 'E3', 'N1']);
    expect(listMoveTargets(model, '天问').map((t) => t.eventId)).toEqual(['E1']);
    expect(listMoveTargets(model, '会议').map((t) => t.eventId)).toEqual(['E3']);
  });

  test('allows creating only a name that is new', () => {
    const model = buildLocalKbModel(baseState());
    expect(canCreateEvent(model, '  ')).toBe(false);
    expect(canCreateEvent(model, '周会')).toBe(false);
    expect(canCreateEvent(model, ' 周会 ')).toBe(false);
    expect(canCreateEvent(model, '新的一件事')).toBe(true);
  });

  test('accepts a suggestion into its event, or creates it when the event is gone', () => {
    const model = buildLocalKbModel(baseState());
    const base = { action: LocalKbPlaceAction.AutoPlace, reason: '', similarity: null };
    expect(resolveSuggestionTarget(model, { ...base, eventId: 'E3', eventName: '周会' })).toEqual({ eventId: 'E3' });
    expect(resolveSuggestionTarget(model, { ...base, eventId: 'GONE', eventName: '旧的事' }))
      .toEqual({ eventId: null, newEventName: '旧的事' });
    expect(resolveSuggestionTarget(model, { ...base, eventId: null, eventName: ' 新建它 ' }))
      .toEqual({ eventId: null, newEventName: '新建它' });
    expect(resolveSuggestionTarget(model, { ...base, eventId: null, eventName: '' })).toBeNull();
    expect(resolveSuggestionTarget(model, null)).toBeNull();
  });
});

describe('jobs', () => {
  const job = (patch: Partial<LocalKbJob>): LocalKbJob => ({
    kind: LocalKbJobKind.Organize,
    status: LocalKbJobStatus.Running,
    step: LocalKbJobStep.ReadText,
    detail: '',
    progress: null,
    startedAt: 1,
    finishedAt: null,
    error: null,
    ...patch,
  });

  test('reads progress, or parses it from the detail', () => {
    expect(getJobProgress(job({ progress: { done: 3, total: 12 } }))).toEqual({ done: 3, total: 12 });
    expect(getJobProgress(job({ progress: { done: 20, total: 12 } }))).toEqual({ done: 12, total: 12 });
    expect(getJobProgress(job({ detail: '41/230' }))).toEqual({ done: 41, total: 230 });
    expect(getJobProgress(job({ detail: '230' }))).toBeNull();
    expect(getJobProgress(job({ progress: { done: 0, total: 0 }, detail: '' }))).toBeNull();
  });

  test('summarizes how tracked new documents were placed', () => {
    const documents = [
      doc('a', { status: LocalKbDocStatus.Placed, eventId: 'E1' }),
      doc('b', { status: LocalKbDocStatus.Pending }),
      doc('c', { status: LocalKbDocStatus.Placed, eventId: 'E1' }),
      doc('d', { status: LocalKbDocStatus.New }),
    ];
    expect(summarizePlacement(new Set(['a', 'b', 'd']), documents)).toEqual({ placed: 1, pending: 1 });
  });
});

describe('performance', () => {
  test('builds the model for 230+ documents quickly', () => {
    const events = Array.from({ length: 60 }, (_, i) => ({
      id: `E${i}`, name: `事 ${i}`, desc: '', categoryId: `cat-${i % 8}`, direct: i % 5 === 0,
    }));
    const state = normalizeLocalKbState({
      categories: Array.from({ length: 8 }, (_, i) => ({ id: `cat-${i}`, name: `类目 ${i}` })),
      events,
      documents: Array.from({ length: 800 }, (_, i) => doc(`d${i}`, { eventId: `E${i % 60}`, dateMs: i + 1 })),
    });
    const started = performance.now();
    const model = buildLocalKbModel(state);
    expect(performance.now() - started).toBeLessThan(100);
    expect(model.counts.documents).toBe(800);
    expect(model.tree.reduce((n, c) => n + c.count, 0)).toBe(800);
  });
});
