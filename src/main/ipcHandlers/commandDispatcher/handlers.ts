import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';

import { CommandDispatcherIpcChannel } from '../../../shared/commandDispatcher/constants';
import {
  type CommandDispatcherDeps,
  CommandHandleStatus,
  createCommandDispatcher,
} from '../../libs/commandDispatcher/handlers';
import { createPendingCommandEvents } from '../../libs/commandDispatcher/pendingEvents';

export type CommandDispatcherHandlerDeps = Omit<
  CommandDispatcherDeps,
  'sendForceExitDialog' | 'sendKickOffline'
>;

const sendToAllWindows = (channel: CommandDispatcherIpcChannel, payload: unknown): void => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(channel, payload);
    }
  }
};

export function registerCommandDispatcherIpcHandlers(deps: CommandDispatcherHandlerDeps): void {
  // Commands that fire during cold start (preload ready, React not yet
  // mounted) would be lost: webContents.send is fire-and-forget and the
  // commandId is already marked processed. The pending buffer replays them
  // to the first renderer that acknowledges readiness.
  const pending = createPendingCommandEvents();
  const dispatcher = createCommandDispatcher({
    ...deps,
    sendForceExitDialog: (event) => {
      pending.bufferDialog(event);
      sendToAllWindows(CommandDispatcherIpcChannel.ForceExitDialog, event);
    },
    sendKickOffline: (event) => {
      pending.bufferKick(event);
      sendToAllWindows(CommandDispatcherIpcChannel.KickOffline, event);
    },
  });

  ipcMain.handle(CommandDispatcherIpcChannel.HandleCommand, async (_event, payload: unknown) => {
    try {
      return await dispatcher.handleCommand(payload);
    } catch (error) {
      console.error('[CommandDispatcher] handleCommand failed:', error);
      return { status: CommandHandleStatus.InternalError };
    }
  });

  ipcMain.handle(CommandDispatcherIpcChannel.ConfirmForceExit, async (_event, commandId: unknown) => {
    try {
      const result = await dispatcher.confirmForceExit(commandId);
      if (result.success) pending.clearDialog();
      return result;
    } catch (error) {
      console.error('[CommandDispatcher] confirmForceExit failed:', error);
      return { success: false };
    }
  });

  ipcMain.handle(CommandDispatcherIpcChannel.AckRendererReady, (event: IpcMainInvokeEvent) => {
    try {
      const sender = event.sender;
      const send = (channel: CommandDispatcherIpcChannel, payload: unknown) => {
        if (!sender.isDestroyed()) sender.send(channel, payload);
      };
      pending.ackRendererReady({
        emitDialog: (dialogEvent) => send(CommandDispatcherIpcChannel.ForceExitDialog, dialogEvent),
        emitKick: (kickEvent) => send(CommandDispatcherIpcChannel.KickOffline, kickEvent),
      });
    } catch (error) {
      console.error('[CommandDispatcher] ackRendererReady failed:', error);
    }
  });
}
