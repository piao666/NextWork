import {
  ChevronDownIcon,
  ChevronRightIcon,
  DocumentDuplicateIcon,
  FolderIcon,
  FolderOpenIcon,
  InboxArrowDownIcon,
  PencilSquareIcon,
  QuestionMarkCircleIcon,
  Squares2X2Icon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import LocalKbMenu, { type LocalKbMenuItem } from './LocalKbMenu';
import {
  getSelectionKey,
  LocalKbNodeKind,
  type LocalKbSelection,
  type LocalKbTreeCategory,
} from './localKbModel';
import { getCategoryLabel, HINT_TEXT, t } from './localKbUi';

const NODE_ICON: Record<LocalKbNodeKind, React.ComponentType<React.SVGProps<SVGSVGElement>>> = {
  [LocalKbNodeKind.All]: Squares2X2Icon,
  [LocalKbNodeKind.Pending]: QuestionMarkCircleIcon,
  [LocalKbNodeKind.New]: InboxArrowDownIcon,
  [LocalKbNodeKind.Category]: FolderIcon,
  [LocalKbNodeKind.Event]: DocumentDuplicateIcon,
};

const RenameInput: React.FC<{
  initial: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}> = ({ initial, onCommit, onCancel }) => {
  const [value, setValue] = useState(initial);
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const finish = (save: boolean): void => {
    if (doneRef.current) return;
    doneRef.current = true;
    if (save) onCommit(value);
    else onCancel();
  };

  return (
    <input
      ref={inputRef}
      value={value}
      aria-label={t('localKbRenameInput')}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          finish(true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      }}
      onBlur={() => finish(true)}
      className="h-7 min-w-0 flex-1 rounded-md border border-primary bg-surface px-1.5 text-xs text-foreground outline-none focus:ring-2 focus:ring-primary/30"
    />
  );
};

interface TreeRowProps {
  kind: LocalKbNodeKind;
  id: string | null;
  label: string;
  count: number;
  depth: number;
  selected: boolean;
  /** undefined when the node cannot collapse. */
  expanded?: boolean;
  editing: boolean;
  /** Category and event nodes can be renamed. */
  renamable: boolean;
  renameDisabled: boolean;
  title?: string;
  /** Overrides the icon of the node kind. */
  icon?: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  onSelect: (selection: LocalKbSelection) => void;
  onToggle: (categoryId: string) => void;
  onStartRename: (selection: LocalKbSelection) => void;
  onCommitRename: (selection: LocalKbSelection, name: string) => void;
  onCancelRename: () => void;
}

const TreeRow: React.FC<TreeRowProps> = React.memo(({
  kind,
  id,
  label,
  count,
  depth,
  selected,
  expanded,
  editing,
  renamable,
  renameDisabled,
  title,
  icon,
  onSelect,
  onToggle,
  onStartRename,
  onCommitRename,
  onCancelRename,
}) => {
  const selection = useMemo<LocalKbSelection>(() => ({ kind, id }), [kind, id]);
  const collapsible = expanded !== undefined && id !== null;
  const Icon = icon ?? (kind === LocalKbNodeKind.Category && expanded ? FolderOpenIcon : NODE_ICON[kind]);
  const canRename = renamable && !renameDisabled;

  const menuItems = useMemo<LocalKbMenuItem[]>(() => (renamable
    ? [{
        key: 'rename',
        label: t('rename'),
        icon: <PencilSquareIcon className="h-4 w-4" aria-hidden="true" />,
        disabled: renameDisabled,
        onSelect: () => onStartRename(selection),
      }]
    : []), [onStartRename, renamable, renameDisabled, selection]);

  return (
    <li>
      <div
        className={`group flex h-8 items-center gap-1 rounded-md pr-1 transition-colors ${
          selected ? 'bg-primary/10 text-primary' : 'text-foreground/85 hover:bg-surface-raised hover:text-foreground'
        }`}
        style={{ paddingLeft: 4 + depth * 16 }}
      >
        {collapsible ? (
          <button
            type="button"
            aria-label={expanded ? t('localKbCollapse') : t('localKbExpand')}
            aria-expanded={expanded}
            onClick={() => onToggle(id)}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-secondary hover:bg-surface-raised hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          >
            {expanded
              ? <ChevronDownIcon className="h-3.5 w-3.5" aria-hidden="true" />
              : <ChevronRightIcon className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
        ) : (
          <span className="w-5 shrink-0" aria-hidden="true" />
        )}
        {editing ? (
          <>
            <Icon className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
            <RenameInput
              initial={label}
              onCommit={(name) => onCommitRename(selection, name)}
              onCancel={onCancelRename}
            />
          </>
        ) : (
          <button
            type="button"
            aria-current={selected ? 'true' : undefined}
            title={title || label}
            onClick={() => onSelect(selection)}
            onDoubleClick={() => {
              if (canRename) onStartRename(selection);
            }}
            onKeyDown={(event) => {
              if (event.key === 'F2' && canRename) {
                event.preventDefault();
                onStartRename(selection);
              } else if (collapsible && event.key === 'ArrowRight' && !expanded) {
                event.preventDefault();
                onToggle(id);
              } else if (collapsible && event.key === 'ArrowLeft' && expanded) {
                event.preventDefault();
                onToggle(id);
              }
            }}
            className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md text-left text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          >
            <Icon className={`h-4 w-4 shrink-0 ${selected ? 'text-primary' : 'text-secondary'}`} aria-hidden="true" />
            <span className={`min-w-0 flex-1 truncate ${selected || depth === 0 ? 'font-medium' : ''}`}>{label}</span>
            <span className={`shrink-0 tabular-nums text-[11px] ${selected ? 'text-primary' : 'text-muted'}`}>{count}</span>
          </button>
        )}
        {renamable && !editing && (
          <LocalKbMenu
            items={menuItems}
            widthPx={152}
            className={`!h-6 !w-6 focus-visible:opacity-100 aria-expanded:opacity-100 group-hover:opacity-100 ${
              selected ? 'opacity-100' : 'opacity-0'
            }`}
          />
        )}
      </div>
    </li>
  );
});
TreeRow.displayName = 'LocalKbTreeRow';

/** A node outside the folder tree, e.g. the filters at the top in the 知识库 tab; selected when selectionKey equals its key. */
export interface LocalKbTreeExtraNode {
  key: string;
  label: string;
  count: number;
  title?: string;
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  /** Show the count in the warning color (something waits for the user). */
  attention?: boolean;
}

const ExtraRow: React.FC<{ node: LocalKbTreeExtraNode; selected: boolean; onSelect: (key: string) => void }> = ({
  node,
  selected,
  onSelect,
}) => {
  const Icon = node.icon;
  const countClass = selected
    ? 'text-primary'
    : node.attention && node.count > 0 ? 'font-medium text-amber-600 dark:text-amber-400' : 'text-muted';
  return (
    <li>
      <div
        className={`flex h-8 items-center gap-1 rounded-md pr-1 transition-colors ${
          selected ? 'bg-primary/10 text-primary' : 'text-foreground/85 hover:bg-surface-raised hover:text-foreground'
        }`}
        style={{ paddingLeft: 4 }}
      >
        <span className="w-5 shrink-0" aria-hidden="true" />
        <button
          type="button"
          aria-current={selected ? 'true' : undefined}
          title={node.title || node.label}
          onClick={() => onSelect(node.key)}
          className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md text-left text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
        >
          <Icon className={`h-4 w-4 shrink-0 ${selected ? 'text-primary' : 'text-secondary'}`} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate font-medium">{node.label}</span>
          <span className={`shrink-0 tabular-nums text-[11px] ${countClass}`}>{node.count}</span>
        </button>
      </div>
    </li>
  );
};

export interface LocalKbTreeProps {
  tree: LocalKbTreeCategory[];
  totalCount: number;
  pendingCount: number;
  newCount: number;
  organized: boolean;
  selectionKey: string;
  collapsed: ReadonlySet<string>;
  editingKey: string | null;
  busy: boolean;
  onSelect: (selection: LocalKbSelection) => void;
  onToggle: (categoryId: string) => void;
  onStartRename: (selection: LocalKbSelection) => void;
  onCommitRename: (selection: LocalKbSelection, name: string) => void;
  onCancelRename: () => void;
  /** Replace the fixed 全部 / 待整理 / 新加入 nodes (the 知识库 tab shows its own filters there). */
  filterNodes?: LocalKbTreeExtraNode[];
  onSelectFilter?: (key: string) => void;
  /**
   * Show 「待整理」 as the last folder of the tree with this many documents (hidden at 0); selecting it
   * selects the Pending node. Used together with filterNodes.
   */
  unsortedCount?: number;
  /** Collapse or expand every category; shows a 「目录」 heading with the toggle. */
  onCollapseAll?: (collapse: boolean) => void;
}

const LocalKbTree: React.FC<LocalKbTreeProps> = ({
  tree,
  totalCount,
  pendingCount,
  newCount,
  organized,
  selectionKey,
  collapsed,
  editingKey,
  busy,
  onSelect,
  onToggle,
  onStartRename,
  onCommitRename,
  onCancelRename,
  filterNodes,
  onSelectFilter,
  unsortedCount,
  onCollapseAll,
}) => {
  const handlers = { onSelect, onToggle, onStartRename, onCommitRename, onCancelRename };
  const fixed: Array<{ kind: LocalKbNodeKind; label: string; count: number }> = [
    { kind: LocalKbNodeKind.All, label: t('localKbNodeAll'), count: totalCount },
    { kind: LocalKbNodeKind.Pending, label: t('localKbNodePending'), count: pendingCount },
    { kind: LocalKbNodeKind.New, label: t('localKbNodeNew'), count: newCount },
  ];
  const collapsibleIds = tree.filter((category) => category.events.length > 0).map((category) => category.id);
  const allCollapsed = collapsibleIds.length > 0 && collapsibleIds.every((id) => collapsed.has(id));
  const showUnsorted = unsortedCount !== undefined && unsortedCount > 0;

  return (
    <nav aria-label={t('localKbTreeLabel')} className="min-h-0 flex-1 overflow-y-auto pb-4 pr-1">
      <ul>
        {filterNodes && onSelectFilter
          ? filterNodes.map((node) => (
              <ExtraRow key={node.key} node={node} selected={selectionKey === node.key} onSelect={onSelectFilter} />
            ))
          : fixed.map((node) => (
              <TreeRow
                key={node.kind}
                kind={node.kind}
                id={null}
                label={node.label}
                count={node.count}
                depth={0}
                selected={selectionKey === node.kind}
                editing={false}
                renamable={false}
                renameDisabled
                {...handlers}
              />
            ))}
      </ul>
      <div className="my-2 border-t border-border" />
      {onCollapseAll && (tree.length > 0 || showUnsorted) && (
        <div className="flex h-7 items-center justify-between pl-2 pr-1">
          <span className="text-[11px] font-medium text-secondary">{t('localKbTreeLabel')}</span>
          {collapsibleIds.length > 0 && (
            <button
              type="button"
              onClick={() => onCollapseAll(!allCollapsed)}
              className="rounded px-1.5 py-0.5 text-[11px] text-secondary hover:bg-surface-raised hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            >
              {allCollapsed ? t('localKbExpandAll') : t('localKbCollapseAll')}
            </button>
          )}
        </div>
      )}
      {!organized && (
        <p className={`px-2 py-1 leading-5 ${HINT_TEXT}`}>{t('localKbNotOrganized')}</p>
      )}
      <ul>
        {tree.map((category) => {
          const categorySelection = { kind: LocalKbNodeKind.Category, id: category.id };
          const categoryKey = getSelectionKey(categorySelection);
          const expanded = !collapsed.has(category.id);
          return (
            <React.Fragment key={category.id}>
              <TreeRow
                kind={LocalKbNodeKind.Category}
                id={category.id}
                label={getCategoryLabel(category.id, category.name)}
                count={category.count}
                depth={0}
                selected={selectionKey === categoryKey}
                expanded={category.events.length > 0 ? expanded : undefined}
                editing={editingKey === categoryKey}
                renamable
                renameDisabled={busy}
                {...handlers}
              />
              {expanded && category.events.map((event) => {
                const eventKey = getSelectionKey({ kind: LocalKbNodeKind.Event, id: event.id });
                return (
                  <TreeRow
                    key={event.id}
                    kind={LocalKbNodeKind.Event}
                    id={event.id}
                    label={event.name}
                    count={event.count}
                    depth={1}
                    selected={selectionKey === eventKey}
                    editing={editingKey === eventKey}
                    renamable
                    renameDisabled={busy}
                    {...handlers}
                  />
                );
              })}
            </React.Fragment>
          );
        })}
        {showUnsorted && (
          <TreeRow
            kind={LocalKbNodeKind.Pending}
            id={null}
            label={t('localKbNodePending')}
            count={unsortedCount}
            depth={0}
            selected={selectionKey === LocalKbNodeKind.Pending}
            editing={false}
            renamable={false}
            renameDisabled
            title={t('localKbUnsortedTip')}
            icon={FolderIcon}
            {...handlers}
          />
        )}
      </ul>
    </nav>
  );
};

export default React.memo(LocalKbTree);
