import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useRef, useState } from 'react';

import { commandDispatcherService } from '../../services/commandDispatcher';
import { i18nService } from '../../services/i18n';
import Modal from '../common/Modal';

interface ForceExitDialogState {
  commandId: string;
  message: string;
  delaySec: number;
}

/**
 * Server-issued FORCE_EXIT dialog. There is no cancel button by design: the
 * app will exit either when the countdown ends or when the user confirms, and
 * the receipt is sent by the main process in both cases.
 */
const ForceExitDialog: React.FC = () => {
  const [dialog, setDialog] = useState<ForceExitDialogState | null>(null);
  const [remaining, setRemaining] = useState(0);
  const confirmingRef = useRef(false);

  useEffect(() => {
    const unsubscribe = commandDispatcherService.onForceExitDialog((event) => {
      confirmingRef.current = false;
      setRemaining(event.delaySec);
      setDialog(event);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!dialog) return undefined;
    const timer = setInterval(() => {
      setRemaining((value) => Math.max(0, value - 1));
    }, 1_000);
    return () => clearInterval(timer);
  }, [dialog]);

  const confirmExit = async () => {
    if (!dialog || confirmingRef.current) return;
    confirmingRef.current = true;
    try {
      await commandDispatcherService.confirmForceExit(dialog.commandId);
    } catch (error) {
      console.error('[CommandDispatcher] force-exit confirm failed:', error);
      confirmingRef.current = false;
    }
  };

  useEffect(() => {
    // Countdown reaching zero confirms on its own, same as the button.
    if (dialog && remaining <= 0 && !confirmingRef.current) {
      void confirmExit();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialog, remaining]);

  if (!dialog) return null;

  return (
    <Modal
      onClose={() => {
        /* Forced exit cannot be dismissed by clicking the backdrop. */
      }}
      overlayClassName="fixed inset-0 z-[9999] flex items-center justify-center modal-backdrop px-4"
      className="modal-content w-full max-w-sm rounded-2xl border border-border bg-surface shadow-modal overflow-hidden"
    >
      <div className="flex items-start gap-3 px-5 py-4">
        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-raised text-destructive">
          <ExclamationTriangleIcon className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-foreground">
            {i18nService.t('commandDispatcher.forceExit.title')}
          </h2>
          <p className="mt-1.5 text-sm leading-5 text-secondary">{dialog.message}</p>
          <p className="mt-1.5 text-sm font-medium text-destructive">
            {i18nService.t('commandDispatcher.forceExit.countdown').replace('{seconds}', String(remaining))}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-end border-t border-border px-5 py-4">
        <button
          type="button"
          onClick={() => void confirmExit()}
          className="px-4 py-2 text-sm font-medium rounded-lg bg-destructive text-destructive-foreground hover:opacity-90 transition-opacity"
        >
          {i18nService.t('commandDispatcher.forceExit.exitNow')}
        </button>
      </div>
    </Modal>
  );
};

export default ForceExitDialog;
