import type Database from 'better-sqlite3';
import { BrowserWindow, dialog, ipcMain } from 'electron';
import path from 'path';

import { CoworkIpcChannel } from '../../../shared/cowork/constants';
import {
  buildSessionDiagnosticsDefaultFileName,
  exportSessionDiagnosticsZip,
} from '../../sessionDiagnostics/archive';
import type { LogCollectionResult } from '../../sessionDiagnostics/logManifest';
import { readSessionDiagnosticsData } from '../../sessionDiagnostics/repository';
import type {
  CoworkSessionDiagnosticsEvidenceCollection,
  CoworkSessionDiagnosticsSessionRow,
} from '../../sessionDiagnostics/types';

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
   * 采集随包带走的机器日志（整机全量，含每类日志目录的采集结果）。
   * 日志是全机的（main / cowork / 网关 / 引擎），含所有会话的文本，外泄面比
   * 会话数据本身更大；仍随包走，是因为日志会被轮转清理，反馈回来时现场往往
   * 已经没了，不打包就无法自证。
   */
  collectLogEntries?: () => LogCollectionResult;
  /**
   * 采集本会话的引擎侧原始证据与应用库补充表。失败由实现方在 sections 里如实
   * 标注，不抛异常——证据缺一类不该让整个导出失败。
   */
  collectEvidence?: (
    session: CoworkSessionDiagnosticsSessionRow,
  ) => CoworkSessionDiagnosticsEvidenceCollection;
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
        const logCollection = deps.collectLogEntries?.() ?? { entries: [], sources: [] };
        const evidence = deps.collectEvidence?.(diagnosticsData.session) ?? { entries: [], sections: [] };
        await exportSessionDiagnosticsZip(outputPath, {
          data: diagnosticsData,
          appVersion: deps.getAppVersion(),
          exportedAt: new Date().toISOString(),
          logEntries: logCollection.entries,
          logSources: logCollection.sources,
          evidenceEntries: evidence.entries,
          evidenceSections: evidence.sections,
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
