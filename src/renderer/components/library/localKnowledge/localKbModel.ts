/**
 * Pure view-model helpers for the 本地知识库 tab: state normalization, tree building,
 * counts, search, date ranges and job summaries. No React and no i18n here so the
 * logic stays testable; components turn the results into localized text.
 */

import {
  LOCAL_KB_NEW_CATEGORY_ID,
  type LocalKbCategory,
  LocalKbDocOrigin,
  LocalKbDocStatus,
  type LocalKbDocument,
  type LocalKbEvent,
  type LocalKbJob,
  LocalKbJobKind,
  LocalKbJobStatus,
  type LocalKbPlaceSuggestion,
  type LocalKbSplitSuggestion,
  type LocalKbState,
} from '../../../../shared/docClassify/constants';

// ---------------------------------------------------------------------------
// Discriminants
// ---------------------------------------------------------------------------

/** Nodes in the left tree. */
export const LocalKbNodeKind = {
  All: 'all',
  Pending: 'pending',
  New: 'new',
  Category: 'category',
  Event: 'event',
} as const;
export type LocalKbNodeKind = typeof LocalKbNodeKind[keyof typeof LocalKbNodeKind];

/** Where a document currently sits, used for the location column. */
export const LocalKbLocationKind = {
  Placed: 'placed',
  Pending: 'pending',
  New: 'new',
  None: 'none',
} as const;
export type LocalKbLocationKind = typeof LocalKbLocationKind[keyof typeof LocalKbLocationKind];

export interface LocalKbSelection {
  kind: LocalKbNodeKind;
  /** Category or event id; null for the fixed nodes. */
  id: string | null;
}

export const LOCAL_KB_ALL_SELECTION: LocalKbSelection = { kind: LocalKbNodeKind.All, id: null };

export const getSelectionKey = (selection: LocalKbSelection): string => (
  selection.id === null ? selection.kind : `${selection.kind}:${selection.id}`
);

// ---------------------------------------------------------------------------
// Normalization: the backend is still filling in fields, so never trust shape.
// ---------------------------------------------------------------------------

export const EMPTY_LOCAL_KB_STATE: LocalKbState = {
  documents: [],
  categories: [],
  events: [],
  organizedAt: null,
  job: null,
  canUndoOrganize: false,
  splitSuggestions: [],
};

const DOC_STATUSES = new Set<string>(Object.values(LocalKbDocStatus));
const JOB_STATUSES = new Set<string>(Object.values(LocalKbJobStatus));
const JOB_KINDS = new Set<string>(Object.values(LocalKbJobKind));

const finiteOr = (value: unknown, fallback: number): number => (
  typeof value === 'number' && Number.isFinite(value) ? value : fallback
);

const stringOr = (value: unknown, fallback: string): string => (
  typeof value === 'string' ? value : fallback
);

const normalizeDocument = (raw: Partial<LocalKbDocument>): LocalKbDocument => {
  const mtimeMs = finiteOr(raw.mtimeMs, finiteOr(raw.addedAt, 0));
  const dateMs = finiteOr(raw.dateMs, 0) > 0 ? finiteOr(raw.dateMs, 0) : mtimeMs;
  const eventId = typeof raw.eventId === 'string' && raw.eventId ? raw.eventId : null;
  const status = typeof raw.status === 'string' && DOC_STATUSES.has(raw.status)
    ? raw.status
    : eventId ? LocalKbDocStatus.Placed : LocalKbDocStatus.New;
  const suggestion = raw.suggestion && typeof raw.suggestion === 'object'
    ? {
        action: raw.suggestion.action,
        eventId: typeof raw.suggestion.eventId === 'string' && raw.suggestion.eventId ? raw.suggestion.eventId : null,
        eventName: stringOr(raw.suggestion.eventName, ''),
        reason: stringOr(raw.suggestion.reason, ''),
        similarity: typeof raw.suggestion.similarity === 'number' ? raw.suggestion.similarity : null,
      }
    : null;
  return {
    id: stringOr(raw.id, ''),
    name: stringOr(raw.name, ''),
    ext: stringOr(raw.ext, ''),
    filePath: stringOr(raw.filePath, ''),
    mtimeMs,
    dateMs,
    sizeBytes: finiteOr(raw.sizeBytes, 0),
    addedAt: finiteOr(raw.addedAt, mtimeMs),
    origin: raw.origin === LocalKbDocOrigin.Agent ? LocalKbDocOrigin.Agent : LocalKbDocOrigin.User,
    status,
    eventId,
    type: stringOr(raw.type, ''),
    reason: stringOr(raw.reason, ''),
    suggestion,
  };
};

const normalizeEvent = (raw: Partial<LocalKbEvent>): LocalKbEvent => ({
  id: stringOr(raw.id, ''),
  name: stringOr(raw.name, ''),
  desc: stringOr(raw.desc, ''),
  categoryId: stringOr(raw.categoryId, LOCAL_KB_NEW_CATEGORY_ID),
  direct: Boolean(raw.direct),
});

const normalizeCategory = (raw: Partial<LocalKbCategory>): LocalKbCategory => ({
  id: stringOr(raw.id, ''),
  name: stringOr(raw.name, ''),
});

const normalizeJob = (raw: Partial<LocalKbJob>): LocalKbJob | null => {
  if (typeof raw.status !== 'string' || !JOB_STATUSES.has(raw.status)) return null;
  const progress = raw.progress
    && typeof raw.progress === 'object'
    && Number.isFinite(raw.progress.done)
    && Number.isFinite(raw.progress.total)
    ? { done: raw.progress.done, total: raw.progress.total }
    : null;
  return {
    kind: typeof raw.kind === 'string' && JOB_KINDS.has(raw.kind) ? raw.kind : LocalKbJobKind.Organize,
    status: raw.status,
    step: raw.step ?? null,
    detail: stringOr(raw.detail, ''),
    progress,
    startedAt: finiteOr(raw.startedAt, 0),
    finishedAt: typeof raw.finishedAt === 'number' && Number.isFinite(raw.finishedAt) ? raw.finishedAt : null,
    error: typeof raw.error === 'string' && raw.error ? raw.error : null,
    missingSourceCount: finiteOr(raw.missingSourceCount, 0),
    organizeSummary: raw.organizeSummary && typeof raw.organizeSummary === 'object'
      ? {
        placed: finiteOr(raw.organizeSummary.placed, 0),
        created: finiteOr(raw.organizeSummary.created, 0),
        suggestions: finiteOr(raw.organizeSummary.suggestions, 0),
      }
      : undefined,
  };
};

const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === 'string');

/** A suggestion is only shown when every part names its documents. */
const normalizeSplitSuggestion = (raw: Partial<LocalKbSplitSuggestion>): LocalKbSplitSuggestion | null => {
  if (typeof raw.eventId !== 'string' || !raw.eventId || !Array.isArray(raw.parts)) return null;
  const parts = raw.parts.filter((part) => part && typeof part === 'object' && isStringArray(part.documentIds)
    && part.documentIds.length > 0).map((part) => ({
    name: stringOr(part.name, ''),
    desc: stringOr(part.desc, ''),
    documentIds: part.documentIds,
    keepOriginal: part.keepOriginal === true,
  }));
  return parts.length > 1 && parts.length === raw.parts.length ? { eventId: raw.eventId, parts } : null;
};

/** Fill every field the page reads so missing backend fields never throw. */
export function normalizeLocalKbState(raw: Partial<LocalKbState> | null | undefined): LocalKbState {
  if (!raw || typeof raw !== 'object') return EMPTY_LOCAL_KB_STATE;
  return {
    documents: Array.isArray(raw.documents)
      ? raw.documents.map(normalizeDocument).filter((d) => d.id)
      : [],
    categories: Array.isArray(raw.categories)
      ? raw.categories.map(normalizeCategory).filter((c) => c.id)
      : [],
    events: Array.isArray(raw.events) ? raw.events.map(normalizeEvent).filter((e) => e.id) : [],
    organizedAt: typeof raw.organizedAt === 'number' && Number.isFinite(raw.organizedAt) ? raw.organizedAt : null,
    job: raw.job && typeof raw.job === 'object' ? normalizeJob(raw.job) : null,
    canUndoOrganize: raw.canUndoOrganize === true,
    splitSuggestions: Array.isArray(raw.splitSuggestions)
      ? raw.splitSuggestions.map(normalizeSplitSuggestion).filter((s): s is LocalKbSplitSuggestion => s !== null)
      : [],
  };
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/** The date shown and sorted on: the document date, else the file's modified time. */
export const getDocDate = (doc: Pick<LocalKbDocument, 'dateMs' | 'mtimeMs'>): number => (
  Number.isFinite(doc.dateMs) && doc.dateMs > 0 ? doc.dateMs : doc.mtimeMs
);

const pad2 = (value: number): string => String(value).padStart(2, '0');

/** Local calendar date as YYYY-MM-DD; empty for missing dates. */
export function formatLocalKbDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Local date and time as YYYY-MM-DD HH:mm. */
export function formatLocalKbDateTime(ms: number): string {
  const date = formatLocalKbDate(ms);
  if (!date) return '';
  const d = new Date(ms);
  return `${date} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export interface LocalKbDateRange {
  start: number;
  end: number;
}

export function getDateRange(docs: ReadonlyArray<LocalKbDocument>): LocalKbDateRange | null {
  let start = Infinity;
  let end = -Infinity;
  for (const doc of docs) {
    const date = getDocDate(doc);
    if (!Number.isFinite(date) || date <= 0) continue;
    if (date < start) start = date;
    if (date > end) end = date;
  }
  return start === Infinity ? null : { start, end };
}

/** "2026-03-01 – 2026-04-12", or a single date when both ends fall on the same day. */
export function formatDateRange(range: LocalKbDateRange | null): string {
  if (!range) return '';
  const start = formatLocalKbDate(range.start);
  const end = formatLocalKbDate(range.end);
  return start === end ? start : `${start} – ${end}`;
}

export interface LocalKbDuration {
  hours: number;
  minutes: number;
  seconds: number;
}

export function splitDuration(ms: number): LocalKbDuration {
  const total = Math.max(0, Math.round((Number.isFinite(ms) ? ms : 0) / 1000));
  return {
    hours: Math.floor(total / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
  };
}

// ---------------------------------------------------------------------------
// Tree model
// ---------------------------------------------------------------------------

export interface LocalKbTreeEvent {
  id: string;
  name: string;
  desc: string;
  count: number;
}

export interface LocalKbTreeCategory {
  id: string;
  /** Raw name; empty for the 「新建的目录」 placeholder or an unknown category. */
  name: string;
  count: number;
  /** Events shown as their own node (two or more documents, or not marked direct). */
  events: LocalKbTreeEvent[];
  /** Documents in one-document events, listed straight under the category. */
  directCount: number;
}

export interface LocalKbModel {
  documents: LocalKbDocument[];
  docById: Map<string, LocalKbDocument>;
  eventById: Map<string, LocalKbEvent>;
  categoryById: Map<string, LocalKbCategory>;
  docsByEvent: Map<string, LocalKbDocument[]>;
  docsByCategory: Map<string, LocalKbDocument[]>;
  tree: LocalKbTreeCategory[];
  /** Ids of events that get their own tree node. */
  eventNodeIds: Set<string>;
  /** Every event holding documents, in tree order (direct ones included). */
  moveTargets: LocalKbMoveTarget[];
  newDocs: LocalKbDocument[];
  pendingDocs: LocalKbDocument[];
  counts: {
    documents: number;
    categories: number;
    events: number;
    newDocs: number;
    pending: number;
  };
}

const byDateAsc = (a: LocalKbDocument, b: LocalKbDocument): number => (
  getDocDate(a) - getDocDate(b) || a.name.localeCompare(b.name)
);

const byDateDesc = (a: LocalKbDocument, b: LocalKbDocument): number => (
  getDocDate(b) - getDocDate(a) || a.name.localeCompare(b.name)
);

/** New and pending documents never count as placed, whatever eventId says. */
const isInEvent = (doc: LocalKbDocument): boolean => (
  doc.eventId !== null && doc.status !== LocalKbDocStatus.New && doc.status !== LocalKbDocStatus.Pending
);

export function buildLocalKbModel(state: LocalKbState): LocalKbModel {
  const docById = new Map<string, LocalKbDocument>();
  const eventById = new Map(state.events.map((e) => [e.id, e]));
  const categoryById = new Map(state.categories.map((c) => [c.id, c]));
  const docsByEvent = new Map<string, LocalKbDocument[]>();
  const newDocs: LocalKbDocument[] = [];
  const pendingDocs: LocalKbDocument[] = [];

  for (const doc of state.documents) {
    docById.set(doc.id, doc);
    if (doc.status === LocalKbDocStatus.New) newDocs.push(doc);
    else if (doc.status === LocalKbDocStatus.Pending) pendingDocs.push(doc);
    if (!isInEvent(doc) || !eventById.has(doc.eventId!)) continue;
    const list = docsByEvent.get(doc.eventId!);
    if (list) list.push(doc);
    else docsByEvent.set(doc.eventId!, [doc]);
  }
  for (const list of docsByEvent.values()) list.sort(byDateAsc);

  // Categories in backend order; events pointing at a missing category get a placeholder at the end.
  const categoryOrder: string[] = state.categories.map((c) => c.id);
  const eventsByCategory = new Map<string, LocalKbEvent[]>();
  for (const event of state.events) {
    if (!categoryById.has(event.categoryId) && !eventsByCategory.has(event.categoryId)) {
      categoryOrder.push(event.categoryId);
    }
    const list = eventsByCategory.get(event.categoryId);
    if (list) list.push(event);
    else eventsByCategory.set(event.categoryId, [event]);
  }

  const tree: LocalKbTreeCategory[] = [];
  const docsByCategory = new Map<string, LocalKbDocument[]>();
  const eventNodeIds = new Set<string>();
  const moveTargets: LocalKbMoveTarget[] = [];
  for (const categoryId of categoryOrder) {
    const events = eventsByCategory.get(categoryId) ?? [];
    const nodes: LocalKbTreeEvent[] = [];
    const categoryDocs: LocalKbDocument[] = [];
    let directCount = 0;
    for (const event of events) {
      const docs = docsByEvent.get(event.id) ?? [];
      if (docs.length === 0) continue;
      moveTargets.push({
        eventId: event.id,
        eventName: event.name,
        categoryId,
        categoryName: categoryById.get(categoryId)?.name ?? '',
        count: docs.length,
      });
      categoryDocs.push(...docs);
      if (event.direct && docs.length <= 1) {
        directCount += docs.length;
      } else {
        nodes.push({ id: event.id, name: event.name, desc: event.desc, count: docs.length });
        eventNodeIds.add(event.id);
      }
    }
    if (categoryDocs.length === 0) continue;
    docsByCategory.set(categoryId, categoryDocs);
    tree.push({
      id: categoryId,
      name: categoryById.get(categoryId)?.name ?? '',
      count: categoryDocs.length,
      events: nodes,
      directCount,
    });
  }

  return {
    documents: state.documents,
    docById,
    eventById,
    categoryById,
    docsByEvent,
    docsByCategory,
    tree,
    eventNodeIds,
    moveTargets,
    newDocs,
    pendingDocs,
    counts: {
      documents: state.documents.length,
      categories: tree.length,
      events: moveTargets.length,
      newDocs: newDocs.length,
      pending: pendingDocs.length,
    },
  };
}

/** A selection pointing at a node that no longer exists (e.g. after re-organizing) falls back to 全部文档. */
export function resolveSelection(model: LocalKbModel, selection: LocalKbSelection): LocalKbSelection {
  if (selection.kind === LocalKbNodeKind.Category) {
    return selection.id !== null && model.docsByCategory.has(selection.id) ? selection : LOCAL_KB_ALL_SELECTION;
  }
  if (selection.kind === LocalKbNodeKind.Event) {
    return selection.id !== null && model.eventNodeIds.has(selection.id) ? selection : LOCAL_KB_ALL_SELECTION;
  }
  return selection;
}

/** Documents for the right pane. An event reads in date order; everything else shows newest first. */
export function getSelectionDocuments(model: LocalKbModel, selection: LocalKbSelection): LocalKbDocument[] {
  switch (selection.kind) {
    case LocalKbNodeKind.Pending:
      return [...model.pendingDocs].sort(byDateDesc);
    case LocalKbNodeKind.New:
      return [...model.newDocs].sort(byDateDesc);
    case LocalKbNodeKind.Category:
      return [...(model.docsByCategory.get(selection.id ?? '') ?? [])].sort(byDateDesc);
    case LocalKbNodeKind.Event:
      return model.docsByEvent.get(selection.id ?? '') ?? [];
    default:
      return [...model.documents].sort(byDateDesc);
  }
}

/**
 * Documents for the 「待整理」 folder at the end of the tree in the 知识库 tab: the ones the model was
 * unsure about, plus the ones not placed yet (placement is automatic, so these are usually only waiting
 * for it to run). Newest first.
 */
export function getUnsortedDocuments(model: LocalKbModel): LocalKbDocument[] {
  return [...model.pendingDocs, ...model.newDocs].sort(byDateDesc);
}

export interface LocalKbDocLocation {
  kind: LocalKbLocationKind;
  categoryId: string | null;
  categoryName: string;
  eventId: string | null;
  eventName: string;
}

export function getDocLocation(model: LocalKbModel, doc: LocalKbDocument): LocalKbDocLocation {
  if (doc.status === LocalKbDocStatus.Pending) {
    return { kind: LocalKbLocationKind.Pending, categoryId: null, categoryName: '', eventId: null, eventName: '' };
  }
  if (doc.status === LocalKbDocStatus.New) {
    return { kind: LocalKbLocationKind.New, categoryId: null, categoryName: '', eventId: null, eventName: '' };
  }
  const event = doc.eventId ? model.eventById.get(doc.eventId) : undefined;
  if (!event) {
    return { kind: LocalKbLocationKind.None, categoryId: null, categoryName: '', eventId: null, eventName: '' };
  }
  return {
    kind: LocalKbLocationKind.Placed,
    categoryId: event.categoryId,
    categoryName: model.categoryById.get(event.categoryId)?.name ?? '',
    eventId: event.id,
    eventName: event.name,
  };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

const searchTerms = (query: string): string[] => query.trim().toLowerCase().split(/\s+/).filter(Boolean);

/** File-name search; every whitespace-separated term has to appear. Newest first. */
export function searchDocuments(docs: ReadonlyArray<LocalKbDocument>, query: string): LocalKbDocument[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [];
  return docs
    .filter((doc) => {
      const name = doc.name.toLowerCase();
      return terms.every((term) => name.includes(term));
    })
    .sort(byDateDesc);
}

// ---------------------------------------------------------------------------
// Move targets (移到… dialog)
// ---------------------------------------------------------------------------

export interface LocalKbMoveTarget {
  eventId: string;
  eventName: string;
  categoryId: string;
  categoryName: string;
  count: number;
}

/**
 * Events a document can move to, filtered by event or category name. `labelCategory` gives the
 * displayed category name so placeholder categories (「新建的目录」) match what the user sees.
 */
export function listMoveTargets(
  model: LocalKbModel,
  query: string,
  labelCategory: (target: LocalKbMoveTarget) => string = (target) => target.categoryName,
): LocalKbMoveTarget[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return model.moveTargets;
  return model.moveTargets.filter((target) => {
    const haystack = `${target.eventName} ${labelCategory(target)}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/** The typed name can become a new event when it is non-empty and no event already has it. */
export function canCreateEvent(model: LocalKbModel, name: string): boolean {
  const trimmed = name.trim().toLowerCase();
  if (!trimmed) return false;
  for (const event of model.eventById.values()) {
    if (event.name.trim().toLowerCase() === trimmed) return false;
  }
  return true;
}

export interface LocalKbMoveRequest {
  eventId: string | null;
  newEventName?: string;
}

/** Turn a pending suggestion into a move; a suggested event that no longer exists becomes a new one. */
export function resolveSuggestionTarget(
  model: LocalKbModel,
  suggestion: LocalKbPlaceSuggestion | null,
): LocalKbMoveRequest | null {
  if (!suggestion) return null;
  if (suggestion.eventId && model.eventById.has(suggestion.eventId)) return { eventId: suggestion.eventId };
  const name = suggestion.eventName.trim();
  return name ? { eventId: null, newEventName: name } : null;
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

export const isJobRunning = (job: LocalKbJob | null): boolean => job?.status === LocalKbJobStatus.Running;

/** Identity of one run, used to remember which finished runs were already announced or dismissed. */
export const getJobKey = (job: LocalKbJob): string => `${job.kind}:${job.startedAt}`;

/** Progress as done/total; falls back to a "3/12" detail while the backend has no progress field. */
export function getJobProgress(job: LocalKbJob): { done: number; total: number } | null {
  if (job.progress && job.progress.total > 0) {
    return { done: Math.min(Math.max(job.progress.done, 0), job.progress.total), total: job.progress.total };
  }
  const match = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(job.detail);
  if (!match) return null;
  const done = Number(match[1]);
  const total = Number(match[2]);
  return total > 0 ? { done: Math.min(done, total), total } : null;
}

export interface LocalKbPlaceSummary {
  placed: number;
  pending: number;
}

/** How the documents that were new when a placement started ended up. */
export function summarizePlacement(
  trackedIds: ReadonlySet<string>,
  documents: ReadonlyArray<LocalKbDocument>,
): LocalKbPlaceSummary {
  let placed = 0;
  let pending = 0;
  for (const doc of documents) {
    if (!trackedIds.has(doc.id)) continue;
    if (doc.status === LocalKbDocStatus.Pending) pending += 1;
    else if (doc.status === LocalKbDocStatus.Placed || doc.status === LocalKbDocStatus.Manual) placed += 1;
  }
  return { placed, pending };
}
