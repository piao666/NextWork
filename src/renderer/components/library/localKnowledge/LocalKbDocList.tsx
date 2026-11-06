import {
  ArrowRightCircleIcon,
  ArrowTopRightOnSquareIcon,
  DocumentTextIcon,
  FolderIcon,
  LightBulbIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import React, { useMemo } from 'react';

import {
  LocalKbDocStatus,
  type LocalKbDocument,
  LocalKbPlaceAction,
} from '../../../../shared/docClassify/constants';
import { MANAGEMENT_TITLE_TEXT } from '../../common/managementTypography';
import FileTypeIcon from '../../icons/fileTypes/FileTypeIcon';
import LocalKbMenu, { type LocalKbMenuItem } from './LocalKbMenu';
import { formatLocalKbDate, getDocDate } from './localKbModel';
import { HINT_TEXT, t, tf } from './localKbUi';

const ROW_MENU_WIDTH_PX = 200;

export interface LocalKbRowActions {
  onOpen: (docId: string) => void;
  onReveal: (docId: string) => void;
  onMove: (docId: string) => void;
  onRemove: (docId: string) => void;
  onAccept: (docId: string) => void;
}

interface DocRowProps {
  doc: LocalKbDocument;
  /** Location text next to the name; empty to hide. */
  location: string;
  busy: boolean;
  revealLabel: string;
  actions: LocalKbRowActions;
}

const suggestionText = (doc: LocalKbDocument): string => {
  const s = doc.suggestion;
  if (!s || !s.eventName) return '';
  const key = s.action === LocalKbPlaceAction.AutoCreate || !s.eventId ? 'localKbSuggestCreate' : 'localKbSuggestPlace';
  return tf(key, { name: s.eventName });
};

const DocRow: React.FC<DocRowProps> = ({ doc, location, busy, revealLabel, actions }) => {
  const pending = doc.status === LocalKbDocStatus.Pending;
  const suggestion = pending ? suggestionText(doc) : '';
  const reason = (pending ? doc.suggestion?.reason || doc.reason : doc.reason).trim();
  const reasonLine = reason ? tf('localKbReason', { reason }) : '';
  const withReason = (text: string): string => (reasonLine ? `${text}\n${reasonLine}` : text);
  const date = formatLocalKbDate(getDocDate(doc));

  const menuItems = useMemo<LocalKbMenuItem[]>(() => [
    {
      key: 'open',
      label: t('localKbOpen'),
      icon: <ArrowTopRightOnSquareIcon className="h-4 w-4" aria-hidden="true" />,
      onSelect: () => actions.onOpen(doc.id),
    },
    {
      key: 'reveal',
      label: revealLabel,
      icon: <FolderIcon className="h-4 w-4" aria-hidden="true" />,
      onSelect: () => actions.onReveal(doc.id),
    },
    {
      key: 'move',
      label: t('localKbMoveTo'),
      icon: <ArrowRightCircleIcon className="h-4 w-4" aria-hidden="true" />,
      disabled: busy,
      onSelect: () => actions.onMove(doc.id),
    },
    {
      key: 'remove',
      label: t('localKbRemove'),
      icon: <TrashIcon className="h-4 w-4" aria-hidden="true" />,
      destructive: true,
      disabled: busy,
      separatorBefore: true,
      onSelect: () => actions.onRemove(doc.id),
    },
  ], [actions, busy, doc.id, revealLabel]);

  return (
    <li
      title={reasonLine || undefined}
      className="group flex min-h-11 items-center gap-3 px-2 py-1.5 transition-colors hover:bg-surface-raised/60"
    >
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-raised">
        <FileTypeIcon fileName={doc.name} className="h-4 w-4" />
      </div>
      {/* Below xl the list column is narrow: the name keeps the first line, type / date / location move to a second line. */}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => actions.onOpen(doc.id)}
            title={withReason(doc.name)}
            className="min-w-0 truncate rounded text-left text-[13px] font-medium text-foreground hover:text-primary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          >
            {doc.name}
          </button>
          {doc.type && (
            <span className="hidden shrink-0 rounded bg-surface-raised px-1.5 py-0.5 text-[11px] text-secondary xl:inline">{doc.type}</span>
          )}
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-secondary xl:hidden">
          {doc.type && <span className="shrink-0 rounded bg-surface-raised px-1.5">{doc.type}</span>}
          <span className="shrink-0 tabular-nums">{date}</span>
          {!pending && location && <span className="min-w-0 truncate" title={location}>{location}</span>}
        </div>
      </div>
      {pending ? (
        <div className="flex min-w-0 max-w-[50%] shrink items-center gap-1.5">
          {suggestion && (
            <span className="inline-flex min-w-0 items-center gap-1 text-xs text-secondary" title={withReason(suggestion)}>
              <LightBulbIcon className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
              <span className="truncate">{suggestion}</span>
            </span>
          )}
          {suggestion && (
            <button
              type="button"
              onClick={() => actions.onAccept(doc.id)}
              disabled={busy}
              className="inline-flex h-6 shrink-0 items-center rounded-md border border-primary/40 px-2 text-[11px] font-medium text-primary transition-colors hover:bg-primary/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('localKbAccept')}
            </button>
          )}
          <button
            type="button"
            onClick={() => actions.onMove(doc.id)}
            disabled={busy}
            className="inline-flex h-6 shrink-0 items-center rounded-md border border-border px-2 text-[11px] text-secondary transition-colors hover:bg-surface-raised hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('localKbMoveTo')}
          </button>
        </div>
      ) : location ? (
        <span className="hidden min-w-0 max-w-[38%] shrink truncate text-xs text-secondary xl:block" title={location}>{location}</span>
      ) : null}
      <span className="hidden w-[5.5rem] shrink-0 text-right tabular-nums text-xs text-secondary xl:block">{date}</span>
      <LocalKbMenu items={menuItems} widthPx={ROW_MENU_WIDTH_PX} />
    </li>
  );
};

const sameSuggestion = (a: LocalKbDocument['suggestion'], b: LocalKbDocument['suggestion']): boolean => (
  a === b || (
    a !== null && b !== null
    && a.action === b.action && a.eventId === b.eventId && a.eventName === b.eventName && a.reason === b.reason
  )
);

/** State pushes recreate every document object; compare the fields a row shows so unchanged rows skip rendering. */
const areRowPropsEqual = (prev: DocRowProps, next: DocRowProps): boolean => (
  prev.location === next.location
  && prev.busy === next.busy
  && prev.revealLabel === next.revealLabel
  && prev.actions === next.actions
  && prev.doc.id === next.doc.id
  && prev.doc.name === next.doc.name
  && prev.doc.type === next.doc.type
  && prev.doc.reason === next.doc.reason
  && prev.doc.status === next.doc.status
  && getDocDate(prev.doc) === getDocDate(next.doc)
  && sameSuggestion(prev.doc.suggestion, next.doc.suggestion)
);

const MemoDocRow = React.memo(DocRow, areRowPropsEqual);

export interface LocalKbDocListProps {
  title: string;
  description: string;
  countText: string;
  dateRangeText: string;
  hint: string;
  emptyText: string;
  docs: LocalKbDocument[];
  getLocation: (doc: LocalKbDocument) => string;
  busy: boolean;
  revealLabel: string;
  actions: LocalKbRowActions;
}

const LocalKbDocList: React.FC<LocalKbDocListProps> = ({
  title,
  description,
  countText,
  dateRangeText,
  hint,
  emptyText,
  docs,
  getLocation,
  busy,
  revealLabel,
  actions,
}) => (
  <section aria-label={title} className="flex min-h-0 min-w-0 flex-1 flex-col">
    <header className="shrink-0 border-b border-border px-2 pb-3">
      <h2 className={`${MANAGEMENT_TITLE_TEXT} truncate font-semibold text-foreground`} title={title}>{title}</h2>
      {description && <p className="mt-1 line-clamp-2 text-xs leading-5 text-secondary">{description}</p>}
      <div className={`mt-1 flex flex-wrap items-center gap-x-2 ${HINT_TEXT}`}>
        <span>{countText}</span>
        {dateRangeText && (
          <>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{dateRangeText}</span>
          </>
        )}
      </div>
      {hint && <p className="mt-2 rounded-lg bg-surface-raised px-2.5 py-1.5 text-xs leading-5 text-secondary">{hint}</p>}
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto pb-6">
      {docs.length === 0 ? (
        <div className="py-16 text-center">
          <DocumentTextIcon className="mx-auto h-8 w-8 text-muted" aria-hidden="true" />
          <p className={`mt-2 ${HINT_TEXT}`}>{emptyText}</p>
        </div>
      ) : (
        <ul className="divide-y divide-border/60">
          {docs.map((doc) => (
            <MemoDocRow
              key={doc.id}
              doc={doc}
              location={getLocation(doc)}
              busy={busy}
              revealLabel={revealLabel}
              actions={actions}
            />
          ))}
        </ul>
      )}
    </div>
  </section>
);

export default LocalKbDocList;
