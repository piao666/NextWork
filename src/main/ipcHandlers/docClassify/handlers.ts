/**
 * 本地知识库文档分类的 IPC handler。渲染层通过 window.electron.docClassify.* 调用。
 * 状态变化由 LocalKbService 自己推送（DocClassifyIpc.Changed），这里不再另外广播。
 */
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'fs';

import {
  DocClassifyIpc,
  type DocClassifyResult,
  type LocalKbAddResult,
  LocalKbDocOrigin,
  type LocalKbDocument,
  type LocalKbModelConfigStatus,
  type LocalKbSettings,
  type LocalKbState,
} from '../../../shared/docClassify/constants';
import { listAvailableLocalArtifacts } from '../../libs/docClassify/libraryArtifacts';
import { LocalKbService } from '../../libs/docClassify/localKbService';
import {
  type DocClassifyModelLinkDeps,
  getDocClassifyModelConfigStatus,
  resolveDocClassifyModelConfig,
} from '../../libs/docClassify/modelConfig';
import type { SqliteStore } from '../../sqliteStore';

export interface DocClassifyHandlerDeps {
  getStore: () => SqliteStore | null;
  /** 本地知识库的数据目录，通常是 userData/local-knowledge。 */
  rootDir: string;
  /** 文档被用户从本地知识库删除时回调（供审计足迹联动清理）。 */
  onDocumentRemoved?: (doc: LocalKbDocument) => void;
  /** 统一模型链路依赖（token 代理端口 + 服务端清单模型解析）；主进程注入。 */
  resolveModelLink?: DocClassifyModelLinkDeps;
}

const fail = (error: unknown): DocClassifyResult<never> => ({
  success: false,
  error: error instanceof Error ? error.message : String(error),
});

/** 注册 IPC 并启动自动收录；返回的服务在应用退出时要调 dispose()。 */
export function registerDocClassifyHandlers(deps: DocClassifyHandlerDeps): LocalKbService {
  const broadcast = (state: LocalKbState): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(DocClassifyIpc.Changed, state);
    }
  };
  // main.ts 的 getStore() 在数据库初始化前会抛错；自动收录启动时就会查一次，这里当作还没准备好
  const getStoreIfReady = (): SqliteStore | null => {
    try {
      return deps.getStore();
    } catch {
      return null;
    }
  };
  const service = new LocalKbService({
    rootDir: deps.rootDir,
    getModelConfig: () => resolveDocClassifyModelConfig(getStoreIfReady(), deps.resolveModelLink),
    onChanged: broadcast,
    onDocumentRemoved: deps.onDocumentRemoved,
    listLocalArtifacts: () => {
      const store = getStoreIfReady();
      return store ? listAvailableLocalArtifacts(store) : [];
    },
  });
  const findDocument = (docId: string) => service.getState().documents.find((d) => d.id === docId);

  ipcMain.handle(DocClassifyIpc.GetState, (): DocClassifyResult<LocalKbState> => ({
    success: true,
    data: service.getState(),
  }));

  ipcMain.handle(DocClassifyIpc.GetModelConfigStatus, (): DocClassifyResult<LocalKbModelConfigStatus> => ({
    success: true,
    data: getDocClassifyModelConfigStatus(getStoreIfReady(), deps.resolveModelLink),
  }));

  ipcMain.handle(DocClassifyIpc.AddFiles, async (event): Promise<DocClassifyResult<LocalKbAddResult>> => {
    try {
      const owner = BrowserWindow.fromWebContents(event.sender) ?? undefined;
      const options: Electron.OpenDialogOptions = {
        properties: ['openFile', 'openDirectory', 'multiSelections'],
      };
      const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
      // No data when the picker is cancelled, so the page shows no result line.
      if (picked.canceled || picked.filePaths.length === 0) return { success: true };
      return { success: true, data: service.addFiles(picked.filePaths) };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(DocClassifyIpc.ImportFromLibrary, (): DocClassifyResult<LocalKbAddResult> => {
    try {
      const store = getStoreIfReady();
      if (!store) throw new Error('Store is not initialized.');
      const sources = listAvailableLocalArtifacts(store);
      const agentPaths = new Set(sources.filter((s) => s.agent).map((s) => s.filePath));
      const originOf = (p: string): LocalKbDocOrigin => (agentPaths.has(p) ? LocalKbDocOrigin.Agent : LocalKbDocOrigin.User);
      return { success: true, data: service.addFiles(sources.map((s) => s.filePath), originOf) };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(DocClassifyIpc.OrganizeAll, (): DocClassifyResult => {
    try {
      service.startOrganizeAll();
      return { success: true };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(DocClassifyIpc.PlacePending, (): DocClassifyResult => {
    try {
      service.startPlacePending();
      return { success: true };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(
    DocClassifyIpc.MoveDocument,
    (_event, docId: string, eventId: string | null, newEventName?: string): DocClassifyResult => {
      const ok = service.moveDocument(docId, eventId, newEventName);
      return ok ? { success: true } : { success: false, error: 'Document or folder not found.' };
    },
  );

  ipcMain.handle(DocClassifyIpc.RemoveDocument, (_event, docId: string): DocClassifyResult => {
    const ok = service.removeDocument(docId);
    return ok ? { success: true } : { success: false, error: 'Document not found.' };
  });

  ipcMain.handle(DocClassifyIpc.OpenDocument, async (_event, docId: string): Promise<DocClassifyResult> => {
    const doc = findDocument(docId);
    if (!doc) return { success: false, error: 'Document not found.' };
    const err = await shell.openPath(doc.filePath);
    return err ? { success: false, error: err } : { success: true };
  });

  ipcMain.handle(DocClassifyIpc.RevealDocument, (_event, docId: string): DocClassifyResult => {
    const doc = findDocument(docId);
    if (!doc) return { success: false, error: 'Document not found.' };
    if (!fs.existsSync(doc.filePath)) return { success: false, error: 'Document file not found.' };
    shell.showItemInFolder(doc.filePath);
    return { success: true };
  });

  ipcMain.handle(DocClassifyIpc.RenameEvent, (_event, eventId: string, name: string): DocClassifyResult => {
    try {
      service.renameEvent(eventId, name);
      return { success: true };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(DocClassifyIpc.RenameCategory, (_event, categoryId: string, name: string): DocClassifyResult => {
    try {
      service.renameCategory(categoryId, name);
      return { success: true };
    } catch (error) {
      return fail(error);
    }
  });

  // Idempotent: cancelling when nothing is running still succeeds (the job may have just finished).
  ipcMain.handle(DocClassifyIpc.CancelJob, (): DocClassifyResult => {
    service.cancelJob();
    return { success: true };
  });

  ipcMain.handle(
    DocClassifyIpc.SetSettings,
    (_event, patch: Partial<LocalKbSettings>): DocClassifyResult<LocalKbSettings> => {
      try {
        return { success: true, data: service.setSettings(patch ?? {}) };
      } catch (error) {
        return fail(error);
      }
    },
  );

  service.start();
  return service;
}
