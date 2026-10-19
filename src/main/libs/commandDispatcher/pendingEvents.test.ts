import { describe, expect, test, vi } from 'vitest';

import { type ForceExitDialogEvent, type KickOfflineEvent } from '../../../shared/commandDispatcher/constants';
import { createPendingCommandEvents } from './pendingEvents';

const dialogEvent: ForceExitDialogEvent = {
  commandId: 'cmd-1',
  message: '管理员已强制您退出登录',
  delaySec: 30,
};

const kickEvent: KickOfflineEvent = {
  commandId: 'cmd-2',
  reason: 'ADMIN_ACTION',
};

describe('createPendingCommandEvents', () => {
  test('replays a buffered FORCE_EXIT dialog to the acking renderer', () => {
    const pending = createPendingCommandEvents();
    pending.bufferDialog(dialogEvent);

    const emitDialog = vi.fn();
    const emitKick = vi.fn();
    pending.ackRendererReady({ emitDialog, emitKick });

    expect(emitDialog).toHaveBeenCalledWith(dialogEvent);
    expect(emitKick).not.toHaveBeenCalled();
  });

  test('keeps the dialog pending across acks until confirmForceExit clears it', () => {
    const pending = createPendingCommandEvents();
    pending.bufferDialog(dialogEvent);

    const emitDialog = vi.fn();
    pending.ackRendererReady({ emitDialog, emitKick: vi.fn() });
    // Second ack (page reload re-subscribes) replays the dialog again — an
    // unacknowledged forced exit must survive a reload.
    pending.ackRendererReady({ emitDialog, emitKick: vi.fn() });
    expect(emitDialog).toHaveBeenCalledTimes(2);

    pending.clearDialog();
    pending.ackRendererReady({ emitDialog, emitKick: vi.fn() });
    expect(emitDialog).toHaveBeenCalledTimes(2);
  });

  test('replays a buffered KICK_OFFLINE exactly once, to the first ack only', () => {
    const pending = createPendingCommandEvents();
    pending.bufferKick(kickEvent);

    const emitKick = vi.fn();
    const first = vi.fn();
    pending.ackRendererReady({ emitDialog: first, emitKick });
    pending.ackRendererReady({ emitDialog: vi.fn(), emitKick });

    expect(emitKick).toHaveBeenCalledTimes(1);
    expect(emitKick).toHaveBeenCalledWith(kickEvent);
  });

  test('does not buffer KICK_OFFLINE after a renderer has acknowledged', () => {
    const pending = createPendingCommandEvents();
    pending.ackRendererReady({ emitDialog: vi.fn(), emitKick: vi.fn() });
    // A kick arriving while a renderer is mounted is delivered by the
    // direct push; buffering it would forceLogout twice on replay.
    pending.bufferKick(kickEvent);

    const emitKick = vi.fn();
    pending.ackRendererReady({ emitDialog: vi.fn(), emitKick });
    expect(emitKick).not.toHaveBeenCalled();
  });

  test('replays both a dialog and a kick from the same cold-start window', () => {
    const pending = createPendingCommandEvents();
    pending.bufferDialog(dialogEvent);
    pending.bufferKick(kickEvent);

    const emitDialog = vi.fn();
    const emitKick = vi.fn();
    pending.ackRendererReady({ emitDialog, emitKick });

    expect(emitDialog).toHaveBeenCalledWith(dialogEvent);
    expect(emitKick).toHaveBeenCalledWith(kickEvent);
  });
});
