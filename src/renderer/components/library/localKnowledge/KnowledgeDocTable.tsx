/**
 * 「知识库 → 文档」的合并列表：本地文档和天问文档在同一张表里，状态只分有没有解析。
 * 列表：勾选 / 文件名（agent 产生的带 AI 标签）/ 大小 / 状态 / 加入时间；卡片：勾选、类型、状态、标题、摘要。
 */

import {
  ArrowPathIcon,
  ArrowRightCircleIcon,
  ArrowTopRightOnSquareIcon,
  Bars3Icon,
  CheckCircleIcon,
  CloudArrowUpIcon,
  DocumentMagnifyingGlassIcon,
  DocumentTextIcon,
  FolderIcon,
  Squares2X2Icon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import React from 'react';

import {
  LocalKbDocOrigin,
  LocalKbDocStatus,
  type LocalKbDocument,
  LocalKbPlaceAction,
} from '../../../../shared/docClassify/constants';
import type { TianwenKbDocument } from '../../../../shared/tianwen/constants';
import { MANAGEMENT_TITLE_TEXT } from '../../common/managementTypography';
import FileTypeIcon from '../../icons/fileTypes/FileTypeIcon';
import {
  canDeepProcess,
  canDeleteParse,
  getParseState,
  getRowName,
  getRowSize,
  getRowTime,
  KnowledgeDocParseState,
  type KnowledgeDocRow,
  KnowledgeDocStatus,
} from './knowledgeDocMerge';
import LocalKbMenu, { type LocalKbMenuItem } from './LocalKbMenu';
import { formatLocalKbDateTime } from './localKbModel';
import { HINT_TEXT, t, tf } from './localKbUi';

const ROW_MENU_WIDTH_PX = 200;

export const KnowledgeDocViewMode = {
  List: 'list',
  Card: 'card',
} as const;
export type KnowledgeDocViewMode = typeof KnowledgeDocViewMode[keyof typeof KnowledgeDocViewMode];

const STATE_LABEL_KEYS: Record<KnowledgeDocParseState, string> = {
  [KnowledgeDocParseState.Unparsed]: 'knowledgeDocStateUnparsed',
  [KnowledgeDocParseState.Parsing]: 'knowledgeDocStateParsing',
  [KnowledgeDocParseState.Parsed]: 'knowledgeDocStateParsed',
  [KnowledgeDocParseState.Failed]: 'knowledgeDocStateFailed',
};

const STATE_CLASS: Record<KnowledgeDocParseState, string> = {
  [KnowledgeDocParseState.Unparsed]: 'bg-surface-raised text-secondary',
  [KnowledgeDocParseState.Parsing]: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  [KnowledgeDocParseState.Parsed]: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  [KnowledgeDocParseState.Failed]: 'bg-red-500/10 text-red-600 dark:text-red-400',
};

/** States that wait for the user in 冲突检查; the badge says where to go. */
const STATUS_TIP_KEYS: Partial<Record<KnowledgeDocStatus, string>> = {
  [KnowledgeDocStatus.Review]: 'knowledgeDocStatusReviewTip',
  [KnowledgeDocStatus.Ready]: 'knowledgeDocStatusReadyTip',
  [KnowledgeDocStatus.Stale]: 'knowledgeDocStaleTip',
};

export interface KnowledgeDocActions {
  onOpenLocal: (docId: string) => void;
  onReveal: (docId: string) => void;
  onMove: (docId: string) => void;
  onRemove: (docId: string) => void;
  onAccept: (docId: string) => void;
  onDeepProcess: (docId: string) => void;
  onOpenCloud: (doc: TianwenKbDocument) => void;
  /** 删除解析（已解析条目的自救口）：只删天问端文档与解析结果，本地记录与检查记录保留。 */
  onDeleteParse: (row: KnowledgeDocRow) => void;
}

/** Check boxes on the rows; only documents in the knowledge base's folders (with a local copy) can be checked. */
export interface KnowledgeDocSelection {
  checkedKeys: ReadonlySet<string>;
  onToggle: (key: string) => void;
  onToggleAll: (keys: string[], checked: boolean) => void;
}

export const isRowSelectable = (row: KnowledgeDocRow): boolean => row.local !== null;

const formatSize = (bytes: number | null): string => {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const getTypeBadge = (row: KnowledgeDocRow): string => {
  const ext = row.local?.ext || row.cloud?.file_type || '';
  if (row.cloud?.type === 'url' && !row.local) return 'URL';
  return ext ? ext.toUpperCase() : 'FILE';
};

const getSuggestionText = (doc: LocalKbDocument): string => {
  const s = doc.suggestion;
  if (doc.status !== LocalKbDocStatus.Pending || !s?.eventName) return '';
  const key = s.action === LocalKbPlaceAction.AutoCreate || !s.eventId ? 'localKbSuggestCreate' : 'localKbSuggestPlace';
  return tf(key, { name: s.eventName });
};

/** Second line: the Tianwen summary when there is one, else where the document sits in the folders. */
const getSecondLine = (row: KnowledgeDocRow, getLocation: (doc: LocalKbDocument) => string): string => {
  const summary = row.cloud?.description?.trim();
  if (summary) return summary;
  if (!row.local) return '';
  return getSuggestionText(row.local) || getLocation(row.local);
};

const buildMenuItems = (
  row: KnowledgeDocRow,
  busy: boolean,
  revealLabel: string,
  actions: KnowledgeDocActions,
): LocalKbMenuItem[] => {
  const { local, cloud } = row;
  const items: LocalKbMenuItem[] = [];
  if (local) {
    items.push({
      key: 'open',
      label: t('localKbOpen'),
      icon: <ArrowTopRightOnSquareIcon className="h-4 w-4" aria-hidden="true" />,
      onSelect: () => actions.onOpenLocal(local.id),
    });
    items.push({
      key: 'reveal',
      label: revealLabel,
      icon: <FolderIcon className="h-4 w-4" aria-hidden="true" />,
      onSelect: () => actions.onReveal(local.id),
    });
  }
  if (cloud) {
    items.push({
      key: 'detail',
      label: t('knowledgeDocViewDetail'),
      icon: <DocumentMagnifyingGlassIcon className="h-4 w-4" aria-hidden="true" />,
      onSelect: () => actions.onOpenCloud(cloud),
    });
  }
  if (local) {
    if (getSuggestionText(local)) {
      items.push({
        key: 'accept',
        label: t('knowledgeDocAcceptSuggestion'),
        icon: <CheckCircleIcon className="h-4 w-4" aria-hidden="true" />,
        disabled: busy,
        onSelect: () => actions.onAccept(local.id),
      });
    }
    items.push({
      key: 'move',
      label: t('localKbMoveTo'),
      icon: <ArrowRightCircleIcon className="h-4 w-4" aria-hidden="true" />,
      disabled: busy,
      onSelect: () => actions.onMove(local.id),
    });
    items.push({
      key: 'deep',
      label: t('knowledgeDocDeepProcess'),
      icon: <CloudArrowUpIcon className="h-4 w-4" aria-hidden="true" />,
      disabled: !canDeepProcess(row),
      onSelect: () => actions.onDeepProcess(local.id),
    });
  }
  // 删除解析（已解析条目的自救口）：只删天问端文档与解析结果，本地记录与冲突检查记录保留；
  // 与「移除」同组共用一条分隔线（移除 = 删本地记录与审计足迹，留云端）。
  const canDelete = canDeleteParse(row);
  if (canDelete) {
    items.push({
      key: 'deleteParse',
      label: t('knowledgeDocDeleteParse'),
      icon: <TrashIcon className="h-4 w-4" aria-hidden="true" />,
      disabled: busy,
      destructive: true,
      separatorBefore: true,
      onSelect: () => actions.onDeleteParse(row),
    });
  }
  if (local) {
    items.push({
      key: 'remove',
      label: t('localKbRemove'),
      icon: <TrashIcon className="h-4 w-4" aria-hidden="true" />,
      destructive: true,
      disabled: busy,
      separatorBefore: !canDelete,
      onSelect: () => actions.onRemove(local.id),
    });
  }
  return items;
};

/** Click on a row: Tianwen details when the document is in Tianwen, else open the local file. */
const openRow = (row: KnowledgeDocRow, actions: KnowledgeDocActions): void => {
  if (row.cloud) actions.onOpenCloud(row.cloud);
  else if (row.local) actions.onOpenLocal(row.local.id);
};

const handleRowKeyDown = (event: React.KeyboardEvent, row: KnowledgeDocRow, actions: KnowledgeDocActions): void => {
  if (event.target !== event.currentTarget) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    openRow(row, actions);
  }
};

const StatusBadge: React.FC<{ status: KnowledgeDocStatus }> = ({ status }) => {
  // 不同步文档只显示「未同步」徽标：它本身就是“待解析”状态，
  // 再叠一个同色的「未解析」只会让一行出现两个状态标签。
  if (status === KnowledgeDocStatus.Stale) return null;
  const state = getParseState(status);
  const tipKey = STATUS_TIP_KEYS[status];
  return (
    <span
      title={tipKey ? t(tipKey) : undefined}
      className={`inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] ${STATE_CLASS[state]}`}
    >
      {t(STATE_LABEL_KEYS[state])}
    </span>
  );
};

/** 不同步徽标：本地内容更新过、天问端仍是旧版本；「解析」即覆盖重传。 */
const StaleBadge: React.FC = () => (
  <span
    title={t('knowledgeDocStaleTip')}
    className="inline-block whitespace-nowrap rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400"
  >
    {t('knowledgeDocStaleBadge')}
  </span>
);

const AiTag: React.FC = () => (
  <span
    title={t('knowledgeDocAiTagTip')}
    className="shrink-0 rounded bg-primary/10 px-1 py-0.5 text-[10px] font-semibold leading-none text-primary"
  >
    {t('knowledgeDocAiTag')}
  </span>
);

const isAgentRow = (row: KnowledgeDocRow): boolean => row.local?.origin === LocalKbDocOrigin.Agent;

const CHECKBOX_CLASS = 'h-3.5 w-3.5 cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-40';

const RowCheckbox: React.FC<{ row: KnowledgeDocRow; selection: KnowledgeDocSelection }> = ({ row, selection }) => {
  const name = getRowName(row);
  const selectable = isRowSelectable(row);
  return (
    <input
      type="checkbox"
      checked={selectable && selection.checkedKeys.has(row.key)}
      disabled={!selectable}
      title={selectable ? undefined : t('knowledgeDocSelectCloudOnly')}
      aria-label={tf('knowledgeDocSelectRow', { name })}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onChange={() => selection.onToggle(row.key)}
      className={CHECKBOX_CLASS}
    />
  );
};

const SelectAllCheckbox: React.FC<{ rows: KnowledgeDocRow[]; selection: KnowledgeDocSelection }> = ({
  rows,
  selection,
}) => {
  const keys = rows.filter(isRowSelectable).map((row) => row.key);
  const checkedCount = keys.filter((key) => selection.checkedKeys.has(key)).length;
  const all = keys.length > 0 && checkedCount === keys.length;
  return (
    <input
      type="checkbox"
      checked={all}
      disabled={keys.length === 0}
      ref={(el) => {
        if (el) el.indeterminate = checkedCount > 0 && !all;
      }}
      aria-label={t('knowledgeDocSelectAll')}
      title={t('knowledgeDocSelectAll')}
      onChange={() => selection.onToggleAll(keys, !all)}
      className={CHECKBOX_CLASS}
    />
  );
};

interface RowProps {
  row: KnowledgeDocRow;
  getLocation: (doc: LocalKbDocument) => string;
  busy: boolean;
  revealLabel: string;
  actions: KnowledgeDocActions;
  selection?: KnowledgeDocSelection;
}

const ListRow: React.FC<RowProps> = ({ row, getLocation, busy, revealLabel, actions, selection }) => {
  const name = getRowName(row);
  const secondLine = getSecondLine(row, getLocation);
  const time = getRowTime(row);
  const checked = Boolean(selection?.checkedKeys.has(row.key));
  return (
    <tr
      tabIndex={0}
      onClick={() => openRow(row, actions)}
      onKeyDown={(event) => handleRowKeyDown(event, row, actions)}
      className={`group cursor-pointer border-b border-border/60 transition-colors last:border-0 hover:bg-surface-raised focus:outline-none focus-visible:bg-surface-raised ${
        checked ? 'bg-primary/5' : ''
      }`}
    >
      {selection && (
        // The whole cell toggles the box, so a near miss does not open the document.
        <td
          className="w-8 py-2.5 pl-3 pr-0 align-top"
          onClick={(event) => {
            event.stopPropagation();
            if (isRowSelectable(row)) selection.onToggle(row.key);
          }}
        >
          <span className="mt-0.5 flex"><RowCheckbox row={row} selection={selection} /></span>
        </td>
      )}
      <td className="max-w-0 px-3 py-2.5">
        <div className="flex items-start gap-2">
          <FileTypeIcon fileName={name} className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <p className="truncate font-medium text-foreground" title={name}>{name}</p>
              {isAgentRow(row) && <AiTag />}
              {row.local?.type && (
                <span className="shrink-0 rounded bg-surface-raised px-1.5 py-0.5 text-[10px] text-secondary">{row.local.type}</span>
              )}
            </div>
            {secondLine && (
              <p className="mt-0.5 line-clamp-1 text-[11px] text-secondary" title={secondLine}>{secondLine}</p>
            )}
          </div>
        </div>
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-secondary">{formatSize(getRowSize(row))}</td>
      <td className="whitespace-nowrap px-3 py-2.5">
        <span className="flex items-center gap-1.5">
          {row.status === KnowledgeDocStatus.Stale && <StaleBadge />}
          <StatusBadge status={row.status} />
        </span>
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-secondary">{time ? formatLocalKbDateTime(time) : '—'}</td>
      <td className="w-10 px-1 py-2.5 text-right">
        <LocalKbMenu items={buildMenuItems(row, busy, revealLabel, actions)} widthPx={ROW_MENU_WIDTH_PX} />
      </td>
    </tr>
  );
};

const CardItem: React.FC<RowProps> = ({ row, getLocation, busy, revealLabel, actions, selection }) => {
  const name = getRowName(row);
  const secondLine = getSecondLine(row, getLocation);
  const time = getRowTime(row);
  const checked = Boolean(selection?.checkedKeys.has(row.key));
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => openRow(row, actions)}
      onKeyDown={(event) => handleRowKeyDown(event, row, actions)}
      className={`flex h-32 cursor-pointer flex-col rounded-xl border bg-surface p-3 text-left transition-colors hover:border-primary/40 hover:bg-surface-raised focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
        checked ? 'border-primary/50' : 'border-border'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {selection && <RowCheckbox row={row} selection={selection} />}
          <span className="rounded bg-surface-raised px-1.5 py-0.5 text-[10px] font-semibold text-secondary">{getTypeBadge(row)}</span>
          {isAgentRow(row) && <AiTag />}
        </div>
        <div className="flex items-center gap-1">
          <span className="flex items-center gap-1">
            {row.status === KnowledgeDocStatus.Stale && <StaleBadge />}
            <StatusBadge status={row.status} />
          </span>
          <LocalKbMenu items={buildMenuItems(row, busy, revealLabel, actions)} widthPx={ROW_MENU_WIDTH_PX} className="!h-6 !w-6" />
        </div>
      </div>
      <h3 className="mt-1.5 line-clamp-2 text-xs font-semibold leading-5 text-foreground" title={name}>{name}</h3>
      <p className="mt-1 line-clamp-2 flex-1 text-[11px] leading-4 text-secondary">{secondLine}</p>
      <div className="mt-1 flex items-center justify-between text-[10px] text-secondary/70">
        <span className="tabular-nums">{time ? formatLocalKbDateTime(time) : ''}</span>
        <span>{formatSize(getRowSize(row))}</span>
      </div>
    </div>
  );
};

export interface KnowledgeDocTableProps {
  title: string;
  hint: string;
  emptyText: string;
  rows: KnowledgeDocRow[];
  viewMode: KnowledgeDocViewMode;
  onViewModeChange: (mode: KnowledgeDocViewMode) => void;
  refreshing: boolean;
  onRefresh: () => void;
  getLocation: (doc: LocalKbDocument) => string;
  busy: boolean;
  revealLabel: string;
  actions: KnowledgeDocActions;
  /** Check boxes; omitted for a read-only list. */
  selection?: KnowledgeDocSelection;
  /** Buttons next to the title, e.g. 「一键解析」 or the actions for the checked rows. */
  headerActions?: React.ReactNode;
}

const ViewToggle: React.FC<{ mode: KnowledgeDocViewMode; onChange: (mode: KnowledgeDocViewMode) => void }> = ({
  mode,
  onChange,
}) => {
  const buttonClass = (active: boolean): string => `inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
    active ? 'bg-surface-raised text-foreground' : 'text-secondary hover:text-foreground'
  }`;
  return (
    <span className="inline-flex h-8 items-center rounded-lg border border-border bg-surface p-0.5">
      <button
        type="button"
        onClick={() => onChange(KnowledgeDocViewMode.Card)}
        aria-pressed={mode === KnowledgeDocViewMode.Card}
        aria-label={t('tianwenKbViewCard')}
        title={t('tianwenKbViewCard')}
        className={buttonClass(mode === KnowledgeDocViewMode.Card)}
      >
        <Squares2X2Icon className="h-4 w-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={() => onChange(KnowledgeDocViewMode.List)}
        aria-pressed={mode === KnowledgeDocViewMode.List}
        aria-label={t('tianwenKbViewList')}
        title={t('tianwenKbViewList')}
        className={buttonClass(mode === KnowledgeDocViewMode.List)}
      >
        <Bars3Icon className="h-4 w-4" aria-hidden="true" />
      </button>
    </span>
  );
};

const KnowledgeDocTable: React.FC<KnowledgeDocTableProps> = ({
  title,
  hint,
  emptyText,
  rows,
  viewMode,
  onViewModeChange,
  refreshing,
  onRefresh,
  getLocation,
  busy,
  revealLabel,
  actions,
  selection,
  headerActions,
}) => {
  const rowProps = { getLocation, busy, revealLabel, actions, selection };
  return (
    <section aria-label={title} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 items-start gap-3 border-b border-border px-2 pb-3">
        <div className="min-w-0 flex-1">
          <h2 className={`${MANAGEMENT_TITLE_TEXT} h-8 truncate font-semibold leading-8 text-foreground`} title={title}>{title}</h2>
          {hint && <p className="mt-2 rounded-lg bg-surface-raised px-2.5 py-1.5 text-xs leading-5 text-secondary">{hint}</p>}
        </div>
        {headerActions && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{headerActions}</div>}
        <ViewToggle mode={viewMode} onChange={onViewModeChange} />
        <button
          type="button"
          onClick={onRefresh}
          aria-label={t('knowledgeDocRefresh')}
          title={t('knowledgeDocRefresh')}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-secondary hover:bg-surface-raised hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
        >
          <ArrowPathIcon className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        {rows.length === 0 ? (
          <div className="py-16 text-center">
            <DocumentTextIcon className="mx-auto h-8 w-8 text-muted" aria-hidden="true" />
            <p className={`mt-2 ${HINT_TEXT}`}>{emptyText}</p>
          </div>
        ) : viewMode === KnowledgeDocViewMode.Card ? (
          <>
            {selection && (
              <label className="flex w-fit cursor-pointer items-center gap-2 px-1 pt-3 text-xs text-secondary">
                <SelectAllCheckbox rows={rows} selection={selection} />
                {t('knowledgeDocSelectAll')}
              </label>
            )}
            <div className="grid grid-cols-1 gap-3 pt-3 sm:grid-cols-2 xl:grid-cols-3">
              {rows.map((row) => <CardItem key={row.key} row={row} {...rowProps} />)}
            </div>
          </>
        ) : (
          <table className="w-full min-w-[600px] table-fixed border-collapse text-left text-xs">
            <colgroup>
              {selection && <col className="w-8" />}
              <col />
              <col className="w-20" />
              <col className="w-20" />
              <col className="w-32" />
              <col className="w-10" />
            </colgroup>
            <thead>
              <tr className="border-b border-border text-[11px] uppercase tracking-wide text-secondary/80">
                {selection && (
                  <th className="py-2 pl-3 pr-0 font-semibold">
                    <span className="flex"><SelectAllCheckbox rows={rows} selection={selection} /></span>
                  </th>
                )}
                <th className="px-3 py-2 font-semibold">{t('tianwenKbColName')}</th>
                <th className="px-3 py-2 font-semibold">{t('tianwenKbColSize')}</th>
                <th className="px-3 py-2 font-semibold">{t('tianwenKbColStatus')}</th>
                <th className="px-3 py-2 font-semibold">{t('knowledgeDocColAdded')}</th>
                <th className="px-1 py-2" aria-label={t('moreActions')} />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => <ListRow key={row.key} row={row} {...rowProps} />)}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
};

export default KnowledgeDocTable;
