/**
 * 「知识库 → 文档」右边列表显示哪些文档：顶上的筛选（全部文档 / 已解析 / 未解析 / 冲突检查）、
 * 目录树里的类目、事、「待整理」文件夹，以及搜索。只算数据，文案在组件里。
 */

import {
  buildCloudRows,
  buildLocalRows,
  KnowledgeDocFilter,
  type KnowledgeDocMatch,
  type KnowledgeDocRow,
  matchesDocFilter,
  searchCloudDocs,
  sortRowsByAddedDesc,
} from './knowledgeDocMerge';
import {
  getSelectionDocuments,
  getUnsortedDocuments,
  type LocalKbModel,
  LocalKbNodeKind,
  type LocalKbSelection,
  searchDocuments,
} from './localKbModel';
import { LocalKbLocationMode } from './localKbUi';

export const KnowledgeDocViewKind = {
  Search: 'search',
  All: 'all',
  Parsed: 'parsed',
  Unparsed: 'unparsed',
  Conflicts: 'conflicts',
  Category: 'category',
  Event: 'event',
  Unsorted: 'unsorted',
} as const;
export type KnowledgeDocViewKind = typeof KnowledgeDocViewKind[keyof typeof KnowledgeDocViewKind];

const FILTER_VIEW: Record<KnowledgeDocFilter, KnowledgeDocViewKind> = {
  [KnowledgeDocFilter.All]: KnowledgeDocViewKind.All,
  [KnowledgeDocFilter.Parsed]: KnowledgeDocViewKind.Parsed,
  [KnowledgeDocFilter.Unparsed]: KnowledgeDocViewKind.Unparsed,
  [KnowledgeDocFilter.Conflicts]: KnowledgeDocViewKind.Conflicts,
};

export interface KnowledgeDocView {
  kind: KnowledgeDocViewKind;
  /** Category or event id for those kinds, else null. */
  id: string | null;
  rows: KnowledgeDocRow[];
  /** How much of a document's folder the second line shows. */
  locationMode: LocalKbLocationMode;
}

/** Every document, flat: the knowledge base's own ones and those only in Tianwen, newest first. */
export function buildAllRows(model: LocalKbModel, match: KnowledgeDocMatch): KnowledgeDocRow[] {
  return sortRowsByAddedDesc([...buildLocalRows(model.documents, match), ...buildCloudRows(match.cloudOnly)]);
}

export interface KnowledgeDocFilterCounts {
  all: number;
  parsed: number;
  unparsed: number;
}

export function countDocFilters(allRows: ReadonlyArray<KnowledgeDocRow>): KnowledgeDocFilterCounts {
  return {
    all: allRows.length,
    parsed: allRows.filter((row) => matchesDocFilter(row, KnowledgeDocFilter.Parsed)).length,
    unparsed: allRows.filter((row) => matchesDocFilter(row, KnowledgeDocFilter.Unparsed)).length,
  };
}

export interface KnowledgeDocViewInput {
  model: LocalKbModel;
  match: KnowledgeDocMatch;
  allRows: KnowledgeDocRow[];
  /** A top entry, or null when a tree node is selected. */
  filter: KnowledgeDocFilter | null;
  /** The tree node, already resolved against the model (resolveSelection). */
  selection: LocalKbSelection;
  query: string;
}

export function buildKnowledgeDocView({
  model,
  match,
  allRows,
  filter,
  selection,
  query,
}: KnowledgeDocViewInput): KnowledgeDocView {
  const q = query.trim();
  if (q) {
    return {
      kind: KnowledgeDocViewKind.Search,
      id: null,
      rows: [...buildLocalRows(searchDocuments(model.documents, q), match), ...buildCloudRows(searchCloudDocs(match.cloudOnly, q))],
      locationMode: LocalKbLocationMode.Full,
    };
  }
  if (selection.kind === LocalKbNodeKind.Category && filter === null) {
    return {
      kind: KnowledgeDocViewKind.Category,
      id: selection.id,
      rows: buildLocalRows(getSelectionDocuments(model, selection), match),
      locationMode: LocalKbLocationMode.EventOnly,
    };
  }
  if (selection.kind === LocalKbNodeKind.Event && filter === null) {
    return {
      kind: KnowledgeDocViewKind.Event,
      id: selection.id,
      rows: buildLocalRows(getSelectionDocuments(model, selection), match),
      locationMode: LocalKbLocationMode.None,
    };
  }
  const unsorted = selection.kind === LocalKbNodeKind.Pending && filter === null ? getUnsortedDocuments(model) : [];
  if (unsorted.length > 0) {
    return {
      kind: KnowledgeDocViewKind.Unsorted,
      id: null,
      rows: buildLocalRows(unsorted, match),
      locationMode: LocalKbLocationMode.None,
    };
  }
  // A top entry, or a tree node that is gone (an emptied 「待整理」): 全部文档.
  const active = filter ?? KnowledgeDocFilter.All;
  return {
    kind: FILTER_VIEW[active],
    id: null,
    rows: active === KnowledgeDocFilter.All ? allRows : allRows.filter((row) => matchesDocFilter(row, active)),
    locationMode: LocalKbLocationMode.Full,
  };
}

/** Identity of what the list shows; the checked rows are cleared when it changes. */
export const getKnowledgeDocViewKey = (view: KnowledgeDocView, query: string): string => (
  `${view.kind}:${view.id ?? ''}:${query.trim()}`
);
