import { ArrowUturnLeftIcon, Squares2X2Icon } from '@heroicons/react/24/outline';
import React, { useEffect, useId, useState } from 'react';

import type { LocalKbState } from '../../../../shared/docClassify/constants';
import Modal from '../../common/Modal';
import { BUTTON, HINT_TEXT, PRIMARY_BUTTON, t, tf } from './localKbUi';

interface LocalKbOrganizeReviewProps {
  state: Pick<LocalKbState, 'canUndoOrganize' | 'documents' | 'events' | 'splitSuggestions'>;
  busy: boolean;
  onUndo: () => void;
  /** Without an event id, accept every suggestion. */
  onAccept: (eventId?: string) => void;
  onIgnore: (eventId: string) => void;
}

/** 整理之后留给用户的入口，放在工具栏下面；没有可做的就不占位置。 */
const LocalKbOrganizeReview: React.FC<LocalKbOrganizeReviewProps> = ({ state, busy, onUndo, onAccept, onIgnore }) => {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const { canUndoOrganize, splitSuggestions } = state;
  const count = splitSuggestions.length;
  useEffect(() => {
    if (count === 0) setOpen(false);
  }, [count]);
  if (!count && !canUndoOrganize) return null;

  const title = tf('localKbSplitSuggestions', { count });
  const docNames = new Map(state.documents.map((d) => [d.id, d.name]));
  const eventNames = new Map(state.events.map((e) => [e.id, e.name]));
  const close = (): void => setOpen(false);

  return (
    <div className="mt-3 flex shrink-0 flex-wrap items-center gap-2">
      {count > 0 && (
        <button type="button" className={BUTTON} aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <Squares2X2Icon className="h-4 w-4" aria-hidden="true" />
          {title}
        </button>
      )}
      {canUndoOrganize && (
        <button type="button" className={BUTTON} disabled={busy} title={t('localKbUndoOrganizeTip')} onClick={onUndo}>
          <ArrowUturnLeftIcon className="h-4 w-4" aria-hidden="true" />
          {t('localKbUndoOrganize')}
        </button>
      )}
      {open && count > 0 && (
        <Modal
          onClose={close}
          onEscape={close}
          overlayClassName="fixed inset-0 z-[9999] flex items-center justify-center modal-backdrop px-4"
          className="modal-content flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-modal"
        >
          <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="flex min-h-0 flex-col">
            <div className="shrink-0 border-b border-border px-5 py-4">
              <h2 id={titleId} className="text-sm font-semibold text-foreground">{title}</h2>
              <p className={`mt-1 ${HINT_TEXT}`}>{t('localKbSplitIntro')}</p>
            </div>
            <ul className="min-h-0 space-y-3 overflow-y-auto px-5 py-4">
              {splitSuggestions.map(({ eventId, parts }) => (
                <li key={eventId} className="rounded-xl border border-border p-3">
                  <h3 className="mb-2 break-words text-sm font-medium text-foreground">{eventNames.get(eventId)}</h3>
                  <ul className="space-y-1">
                    {parts.map((part) => (
                      <li key={part.documentIds[0]}>
                        <details>
                          <summary className="cursor-pointer break-words text-xs text-foreground">
                            {tf(part.keepOriginal ? 'localKbSplitPartKept' : 'localKbSplitPart', {
                              name: part.name, count: part.documentIds.length,
                            })}
                          </summary>
                          {part.desc && <p className="mt-1 pl-3 text-xs text-secondary">{part.desc}</p>}
                          <ul className="list-disc space-y-0.5 py-1 pl-7 text-xs text-secondary">
                            {part.documentIds.map((id) => <li key={id} className="break-words">{docNames.get(id)}</li>)}
                          </ul>
                        </details>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className={PRIMARY_BUTTON} disabled={busy} onClick={() => onAccept(eventId)}>
                      {t('localKbAcceptSplit')}
                    </button>
                    <button type="button" className={BUTTON} disabled={busy} onClick={() => onIgnore(eventId)}>
                      {t('localKbIgnoreSplit')}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex shrink-0 justify-end gap-2 border-t border-border px-5 py-3">
              <button type="button" className={BUTTON} onClick={close}>{t('close')}</button>
              {count > 1 && (
                <button type="button" className={PRIMARY_BUTTON} disabled={busy} onClick={() => onAccept()}>
                  {t('localKbAcceptAllSplits')}
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

export default LocalKbOrganizeReview;
