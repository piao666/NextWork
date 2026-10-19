import { type ForceExitDialogEvent, type KickOfflineEvent } from '../../../shared/commandDispatcher/constants';

export interface PendingCommandEventsDeps {
  emitDialog: (event: ForceExitDialogEvent) => void;
  emitKick: (event: KickOfflineEvent) => void;
}

/**
 * Buffer for command events that fire before any renderer is mounted.
 *
 * `webContents.send` is fire-and-forget: a FORCE_EXIT or KICK_OFFLINE that
 * arrives during cold start (preload ready, React not yet mounted) is lost
 * with no retry — and the idempotency set already marks the commandId, so
 * the server cannot fix this by re-dispatching. The renderer closes the gap
 * itself: its first subscription acknowledges readiness and replays what
 * was buffered.
 *
 * - FORCE_EXIT stays buffered until confirmForceExit: an unacknowledged
 *   forced exit must survive a cold start or a page reload. Re-delivery is
 *   idempotent (the dialog just re-renders the same event).
 * - KICK_OFFLINE is one-shot: buffered only while no renderer has ever
 *   acknowledged, replayed once, then dropped — a remount must not trigger
 *   a second forceLogout.
 */
export const createPendingCommandEvents = () => {
  let pendingDialog: ForceExitDialogEvent | null = null;
  let pendingKick: KickOfflineEvent | null = null;
  let anyRendererReady = false;

  const bufferDialog = (event: ForceExitDialogEvent): void => {
    pendingDialog = event;
  };

  const bufferKick = (event: KickOfflineEvent): void => {
    if (anyRendererReady) return;
    pendingKick = event;
  };

  const clearDialog = (): void => {
    pendingDialog = null;
  };

  const ackRendererReady = (deps: PendingCommandEventsDeps): void => {
    const isFirstAck = !anyRendererReady;
    anyRendererReady = true;
    if (pendingDialog) deps.emitDialog(pendingDialog);
    if (isFirstAck && pendingKick) {
      deps.emitKick(pendingKick);
      pendingKick = null;
    }
  };

  return { bufferDialog, bufferKick, clearDialog, ackRendererReady };
};
