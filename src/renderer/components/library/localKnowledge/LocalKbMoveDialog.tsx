import {
  CheckIcon,
  DocumentDuplicateIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';

import type { LocalKbDocument } from '../../../../shared/docClassify/constants';
import { MANAGEMENT_TITLE_TEXT } from '../../common/managementTypography';
import Modal from '../../common/Modal';
import {
  canCreateEvent,
  listMoveTargets,
  type LocalKbModel,
  type LocalKbMoveRequest,
  type LocalKbMoveTarget,
} from './localKbModel';
import { getCategoryLabel, HINT_TEXT, ICON_BUTTON, t, tf } from './localKbUi';

interface MoveOption {
  key: string;
  request: LocalKbMoveRequest;
  label: string;
  meta: string;
  current: boolean;
  create: boolean;
}

const labelTarget = (target: LocalKbMoveTarget): string => getCategoryLabel(target.categoryId, target.categoryName);

export interface LocalKbMoveDialogProps {
  /** One or more documents moved together. */
  docs: LocalKbDocument[];
  model: LocalKbModel;
  onClose: () => void;
  onMove: (request: LocalKbMoveRequest) => void;
}

/** The folder every document is in, if they share one; that option is marked 「当前位置」. */
const sharedEventId = (docs: LocalKbDocument[]): string | null => {
  const first = docs[0]?.eventId ?? null;
  return first && docs.every((doc) => doc.eventId === first) ? first : null;
};

const LocalKbMoveDialog: React.FC<LocalKbMoveDialogProps> = ({ docs, model, onClose, onMove }) => {
  const currentEventId = sharedEventId(docs);
  const title = docs.length === 1
    ? tf('localKbMoveTitle', { name: docs[0].name })
    : tf('localKbMoveTitleMany', { count: docs.length });
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const titleId = useId();
  const listId = useId();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // 已有的事在前、「新建」在最后：输入的词能匹配到已有的事时，回车放进匹配的事，不会误建一件新的
  const options = useMemo<MoveOption[]>(() => {
    const result: MoveOption[] = [];
    const name = query.trim();
    for (const target of listMoveTargets(model, query, labelTarget)) {
      result.push({
        key: target.eventId,
        request: { eventId: target.eventId },
        label: target.eventName,
        meta: `${labelTarget(target)} · ${tf('localKbDocCountShort', { count: target.count })}`,
        current: target.eventId === currentEventId,
        create: false,
      });
    }
    if (canCreateEvent(model, name)) {
      result.push({
        key: '__create__',
        request: { eventId: null, newEventName: name },
        label: tf('localKbMoveCreate', { name }),
        meta: t('localKbMoveCreateMeta'),
        current: false,
        create: true,
      });
    }
    return result;
  }, [currentEventId, model, query]);

  // activeIndex 为 -1 时默认高亮第一项能选的（跳过「当前位置」）；输入变了就回到默认
  const firstSelectable = options.findIndex((option) => !option.current);
  const highlighted = activeIndex >= 0 && activeIndex < options.length ? activeIndex : Math.max(firstSelectable, 0);

  useEffect(() => {
    setActiveIndex(-1);
  }, [query]);

  useEffect(() => {
    const item = listRef.current?.querySelector<HTMLElement>(`[data-index="${highlighted}"]`);
    item?.scrollIntoView({ block: 'nearest' });
  }, [highlighted]);

  const choose = (option: MoveOption | undefined): void => {
    if (!option || option.current) return;
    onMove(option.request);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex(Math.min(highlighted + 1, options.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(Math.max(highlighted - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(options[highlighted]);
    }
  };

  return (
    <Modal
      onClose={onClose}
      onEscape={onClose}
      overlayClassName="fixed inset-0 z-[9999] flex items-center justify-center modal-backdrop px-4"
      className="modal-content flex max-h-[min(560px,80vh)] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-modal"
    >
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-start gap-2 px-5 pb-3 pt-4">
          <h2 id={titleId} className={`${MANAGEMENT_TITLE_TEXT} min-w-0 flex-1 break-all font-semibold text-foreground`}>
            {title}
          </h2>
          <button type="button" onClick={onClose} aria-label={t('close')} className={`${ICON_BUTTON} -mr-2 -mt-1`}>
            <XMarkIcon className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="shrink-0 px-5 pb-3">
          <div className="relative">
            <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden="true" />
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={t('localKbMoveSearchPlaceholder')}
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={options[highlighted] ? `${listId}-${highlighted}` : undefined}
              className="h-9 w-full rounded-xl border border-border bg-surface pl-9 pr-3 text-xs text-foreground outline-none placeholder:text-muted focus:ring-2 focus:ring-primary/30"
            />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto border-t border-border px-2 py-2">
          {options.length === 0 ? (
            <p className={`px-3 py-6 text-center ${HINT_TEXT}`}>{t('localKbMoveEmpty')}</p>
          ) : (
            <ul ref={listRef} id={listId} role="listbox" aria-labelledby={titleId}>
              {options.map((option, index) => {
                const active = index === highlighted;
                return (
                  <li key={option.key} role="presentation">
                    <button
                      id={`${listId}-${index}`}
                      data-index={index}
                      type="button"
                      role="option"
                      aria-selected={active}
                      aria-disabled={option.current || undefined}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => choose(option)}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
                        active ? 'bg-surface-raised' : ''
                      } ${option.current ? 'cursor-default opacity-60' : ''}`}
                    >
                      {option.create
                        ? <PlusIcon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                        : <DocumentDuplicateIcon className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />}
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-xs font-medium ${option.create ? 'text-primary' : 'text-foreground'}`}>
                          {option.label}
                        </span>
                        <span className="block truncate text-[11px] text-secondary">{option.meta}</span>
                      </span>
                      {option.current && (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-secondary">
                          <CheckIcon className="h-3.5 w-3.5" aria-hidden="true" />
                          {t('localKbMoveCurrent')}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </Modal>
  );
};

export default LocalKbMoveDialog;
