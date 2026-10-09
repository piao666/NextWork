import type Database from 'better-sqlite3';
import { BrowserWindow, dialog, ipcMain } from 'electron';
import path from 'path';

import { CoworkIpcChannel } from '../../../shared/cowork/constants';
import {
  buildSessionDiagnosticsDefaultFileName,
  exportSessionDiagnosticsZip,
} from '../../sessionDiagnostics/archive';
import { readSessionDiagnosticsData } from '../../sessionDiagnostics/repository';
import type { CoworkSessionDiagnosticsLogEntry } from '../../sessionDiagnostics/types';

export interface SessionDiagnosticsHandlerDeps {
  getDatabase: () => Database.Database;
  getAppVersion: () => string;
  getDownloadsPath: () => string;
  /**
   * 会话是否归当前账号。诊断包会把会话全量消息（含 systemPrompt / cwd）打包成
   * zip 落盘，是「按 id 直取」里外泄面最大的一条，必须先过归属闸。
   */
  isSessionAccessibleForCurrentAccount: (sessionId: string | null | undefined) => boolean;
  /**
   * 采集随包带走的机器日志。日志是全机的（main / cowork / 网关 / 引擎），含所有
   * 会话的文本，外泄面比会话数据本身更大；仍随包走，是因为日志只保留 7 天，
   * 反馈回来时现场往往已经轮转没了，不打包就无法自证。
   */
  collectLogEntries?: () => CoworkSessionDiagnosticsLogEntry[];
}

const ensureZipFileName = (value: string): string => (
  value.toLowerCase().endsWith('.zip') ? value : `${value}.zip`
);

export function registerSessionDiagnosticsHandlers(
  deps: SessionDiagnosticsHandlerDeps,
): void {
  ipcMain.handle(
    CoworkIpcChannel.ExportSessionDiagnostics,
    async (
      event,
      options: {
        sessionId?: string;
      },
    ) => {
      try {
        const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
        if (!sessionId) {
          return { success: false, error: 'Session id is required' };
        }
        if (!deps.isSessionAccessibleForCurrentAccount(sessionId)) {
          return { success: false, error: 'Session not found' };
        }

        const diagnosticsData = readSessionDiagnosticsData(deps.getDatabase(), sessionId);
        if (!diagnosticsData) {
          return { success: false, error: 'Session not found' };
        }

        const defaultName = buildSessionDiagnosticsDefaultFileName({
          title: diagnosticsData.session.title,
          sessionId,
        });
        const ownerWindow = BrowserWindow.fromWebContents(event.sender);
        const saveOptions = {
          defaultPath: path.join(deps.getDownloadsPath(), defaultName),
          filters: [{ name: 'ZIP', extensions: ['zip'] }],
        };
        const saveResult = ownerWindow
          ? await dialog.showSaveDialog(ownerWindow, saveOptions)
          : await dialog.showSaveDialog(saveOptions);

        if (saveResult.canceled || !saveResult.filePath) {
          return { success: true, canceled: true };
        }

        const outputPath = ensureZipFileName(saveResult.filePath);
        await exportSessionDiagnosticsZip(outputPath, {
          data: diagnosticsData,
          appVersion: deps.getAppVersion(),
          exportedAt: new Date().toISOString(),
          logEntries: deps.collectLogEntries?.() ?? [],
        });

        return { success: true, canceled: false, path: outputPath };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to export session diagnostics',
        };
      }
    },
  );
}
