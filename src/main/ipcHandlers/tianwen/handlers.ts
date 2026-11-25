/**
 * 天问知识库 IPC Handler 注册。
 *
 * 渲染进程通过 window.electron.tianwen.* 调用这些 handler。
 * 注册点在 main.ts 的 registerAllIpcHandlers 调用链中。
 */

import { BrowserWindow, dialog, ipcMain } from 'electron';
import fs from 'fs';
import path from 'path';

import { KNOWLEDGE_AUDIT_UPLOADABLE_EXTENSIONS } from '../../../shared/knowledgeAudit/constants';
import { TIANWEN_DEFAULT_BASE_URL, type TianwenConfig, TianwenIpc, type TianwenKbDocumentsRequest, type TianwenSearchRequest, type TianwenWikiGraphRequest, type TianwenWikiLogRequest, type TianwenWikiPageListRequest } from '../../../shared/tianwen/constants';
import { OpenClawConfigImpact } from '../../libs/openclawConfigImpact';
import {
  sendTianwenSmsCode,
  tianwenGetAuthConfig,
  tianwenGetTenants,
  tianwenPhoneLogin,
  tianwenPhoneLoginConfirm,
  tianwenResetApiKey,
  tianwenSwitchTenant,
} from '../../libs/tianwen/tianwenAuthClient';
import type { TianwenAutoConnectResult } from '../../libs/tianwen/tianwenAutoConnect';
import {
  createKnowledgeBase,
  deleteKbDocument,
  downloadKbDocument,
  ensureNextWorkKb,
  getKbDetail,
  getKbDocument,
  getKbWikiGraph,
  getKbWikiIndex,
  getKbWikiLog,
  getKbWikiPage,
  getKbWikiStats,
  listKbDocumentChunks,
  listKbDocuments,
  listKbTags,
  listKbWikiPages,
  listKnowledgeBases,
  previewKbDocument,
  searchKbWiki,
  searchKnowledge,
} from '../../libs/tianwen/tianwenClient';
import {
  deleteTianwenConfig,
  getTianwenConfig,
  setTianwenConfig,
} from '../../libs/tianwen/tianwenConfigStore';
import type { SqliteStore } from '../../sqliteStore';

export interface TianwenHandlerDeps {
  getStore: () => SqliteStore;
  getAccountOwnerKey: () => string;
  connectCurrentUser: (baseUrl?: string) => Promise<TianwenAutoConnectResult>;
  /** 用户可见的 NextWork 下载目录（系统下载目录，用户可能在系统里改过位置）。 */
  getDownloadsPath: () => string;
  syncOpenClawConfig: (options: {
    reason: string;
    restartGatewayIfRunning?: boolean;
    expectedImpact?: OpenClawConfigImpact;
  }) => Promise<{ success: boolean; changed: boolean }>;
}

/**
 * 解析「NextWork 下载目录」：优先系统下载目录。取不到（未设置/异常/空值）时返回
 * undefined，由 downloadKbDocument 回退到临时目录，保持旧行为兼容。
 */
function resolveDownloadTargetDir(deps: TianwenHandlerDeps): string | undefined {
  try {
    const dir = deps.getDownloadsPath();
    return dir && dir.trim() ? dir : undefined;
  } catch (error) {
    console.warn('[Tianwen] failed to resolve downloads directory, falling back to temp', error);
    return undefined;
  }
}

/**
 * 只在 apiKey + kbId 都就绪时才 sync 到 OpenClaw（注入 search_knowledge 工具）。
 * 保存 baseUrl / 解绑等操作不触发网关重启——天问绑定是独立的 HTTP 调用，不依赖网关。
 */
function syncTianwenConfigIfNeeded(deps: TianwenHandlerDeps, config: TianwenConfig | undefined): void {
  if (!config?.apiKey || !config?.kbId) return;
  void deps
    .syncOpenClawConfig({
      reason: 'tianwen:config-updated',
      restartGatewayIfRunning: true,
      expectedImpact: OpenClawConfigImpact.Restart,
    })
    .catch((error: unknown) => {
      console.error('[Tianwen] Failed to sync OpenClaw config', error);
    });
}

export function registerTianwenHandlers(deps: TianwenHandlerDeps): void {
  const { getStore } = deps;
  const getConfig = (store: SqliteStore): TianwenConfig | undefined => (
    getTianwenConfig(store, deps.getAccountOwnerKey())
  );
  const setConfig = (store: SqliteStore, config: TianwenConfig): void => {
    setTianwenConfig(store, deps.getAccountOwnerKey(), config);
  };

  // —— 配置读写 ——

  ipcMain.handle(TianwenIpc.GetConfig, () => getConfig(getStore()) ?? null);

  ipcMain.handle(TianwenIpc.Configure, (_event, config: TianwenConfig) => {
    const previous = getConfig(getStore());
    setConfig(getStore(), config);
    // 只有 apiKey + kbId 决定「是否注入 search_knowledge 工具」；改其他偏好
    //（自动入库、自动冲突检查）不影响 OpenClaw 配置，不应触发同步/网关重启。
    if (previous?.apiKey !== config.apiKey || previous?.kbId !== config.kbId) {
      syncTianwenConfigIfNeeded(deps, config);
    }
    return { success: true };
  });

  ipcMain.handle(TianwenIpc.CompleteBinding, async (_event, config: TianwenConfig) => {
    if (!config?.apiKey) {
      throw new Error('未获取到天问 API key');
    }

    // 绑定只在 NextWork 专用知识库也准备完成后才落库，避免出现半成品状态。
    const kbId = await ensureNextWorkKb(config);
    const completedConfig: TianwenConfig = {
      ...config,
      kbId,
      autoUpload: config.autoUpload !== false,
    };
    setConfig(getStore(), completedConfig);
    syncTianwenConfigIfNeeded(deps, completedConfig);
    return completedConfig;
  });

  ipcMain.handle(TianwenIpc.ClearConfig, () => {
    const previousConfig = getConfig(getStore());
    deleteTianwenConfig(getStore(), deps.getAccountOwnerKey());

    // 解绑后需要强制同步一次，把已经注入 OpenClaw 的 search_knowledge 工具移除。
    // 不能调用 syncTianwenConfigIfNeeded(undefined)，因为该辅助函数会直接返回。
    if (previousConfig?.apiKey && previousConfig?.kbId) {
      void deps
        .syncOpenClawConfig({
          reason: 'tianwen:config-cleared',
          restartGatewayIfRunning: true,
          expectedImpact: OpenClawConfigImpact.Restart,
        })
        .catch((error: unknown) => {
          // 本地解绑已经完成；网关同步在后台执行，失败不应把 UI 留在“仍然绑定”的假状态。
          console.error('[Tianwen] Failed to sync OpenClaw config after unbinding', error);
        });
    }
    return { success: true };
  });

  // —— 认证（能力一）——

  ipcMain.handle(TianwenIpc.Connect, async (_event, baseUrl?: string) => {
    return await deps.connectCurrentUser(baseUrl);
  });

  ipcMain.handle(TianwenIpc.CheckAuthConfig, async (_event, baseUrl?: string) => {
    const config = getConfig(getStore());
    const url = baseUrl || config?.baseUrl || TIANWEN_DEFAULT_BASE_URL;
    return await tianwenGetAuthConfig(url);
  });

  ipcMain.handle(TianwenIpc.SendSmsCode, async (_event, phone: string) => {
    const config = getConfig(getStore());
    const baseUrl = config?.baseUrl;
    return await sendTianwenSmsCode(phone, baseUrl);
  });

  ipcMain.handle(
    TianwenIpc.PhoneLogin,
    async (_event, phone: string, code: string) => {
      const config = getConfig(getStore());
      const baseUrl = config?.baseUrl;
      return await tianwenPhoneLogin(phone, code, baseUrl);
    },
  );

  ipcMain.handle(
    TianwenIpc.PhoneLoginConfirm,
    async (_event, preLoginToken: string, deptId: number, phone: string) => {
      const config = getConfig(getStore());
      const baseUrl = config?.baseUrl;
      return await tianwenPhoneLoginConfirm(preLoginToken, deptId, phone, baseUrl);
    },
  );

  ipcMain.handle(TianwenIpc.GetTenants, async (_event, jwt: string) => {
    const config = getConfig(getStore());
    const baseUrl = config?.baseUrl;
    return await tianwenGetTenants(jwt, baseUrl);
  });

  ipcMain.handle(
    TianwenIpc.SwitchTenant,
    async (_event, jwt: string, tenantId: number | string) => {
      const config = getConfig(getStore());
      const baseUrl = config?.baseUrl;
      return await tianwenSwitchTenant(jwt, tenantId, baseUrl);
    },
  );

  ipcMain.handle(
    TianwenIpc.ResetApiKey,
    async (_event, jwt: string, tenantId: string | number) => {
      const config = getConfig(getStore());
      const baseUrl = config?.baseUrl;
      return await tianwenResetApiKey(jwt, tenantId, baseUrl);
    },
  );

  ipcMain.handle(TianwenIpc.GetBindStatus, async () => {
    const config = getConfig(getStore());
    const configured = Boolean(config?.apiKey && config.kbId);
    return {
      configured,
      hasKbId: configured,
      privateDeploy: config?.privateDeploy ?? false,
      tenantName: config?.tianwenTenantName,
      boundAt: config?.boundAt,
    };
  });

  // —— 知识库操作（能力二 + 三）——

  ipcMain.handle(TianwenIpc.ListKnowledgeBases, async () => {
    const config = getConfig(getStore());
    if (!config?.apiKey) return [];
    return await listKnowledgeBases(config);
  });

  ipcMain.handle(
    TianwenIpc.CreateKnowledgeBase,
    async (_event, name: string) => {
      const config = getConfig(getStore());
      if (!config?.apiKey) throw new Error('未配置天问 API key');
      return await createKnowledgeBase(config, name);
    },
  );

  // TianwenIpc.UploadFile 已不再注册（入云前本地审计改造，开发方案 §16.1）：
  // uploadFileToKb 现在是主进程内部能力，只允许 knowledgeAuditCoordinator
  // 在用户完成本地检测与选择后调用；Renderer 走 knowledgeAudit.submitBatch /
  // knowledgeAudit.uploadSelected。

  // —— 新增文档（上传文件 / 文件夹，对齐天问 upload 菜单）——

  /**
   * 知识库可上传的文件扩展名——与知识审计上传门禁共用同一份白名单
   * （`KNOWLEDGE_AUDIT_UPLOADABLE_EXTENSIONS`）：文件选择器不能提供门禁必然拒绝的类型
   * （如 html/htm、旧版 doc/ppt/xls）。
   */
  const KB_UPLOAD_EXTENSIONS = new Set<string>(KNOWLEDGE_AUDIT_UPLOADABLE_EXTENSIONS);
  /** 文件夹递归收集上限，防失控。 */
  const KB_UPLOAD_MAX_FILES = 200;
  const KB_UPLOAD_MAX_DEPTH = 6;

  const openUploadDialog = async (
    event: Electron.IpcMainInvokeEvent,
    options: Electron.OpenDialogOptions,
  ): Promise<string[]> => {
    const owner = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const result = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? [] : result.filePaths;
  };

  /** 递归收集文件夹内可上传文件（跳过隐藏文件/目录与 node_modules）。 */
  const collectFolderFiles = (dir: string, depth: number, out: string[]): void => {
    if (depth > KB_UPLOAD_MAX_DEPTH || out.length >= KB_UPLOAD_MAX_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // 无权限/已消失，跳过
    }
    for (const entry of entries) {
      if (out.length >= KB_UPLOAD_MAX_FILES) return;
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        collectFolderFiles(fullPath, depth + 1, out);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).replace('.', '').toLowerCase();
        if (KB_UPLOAD_EXTENSIONS.has(ext)) {
          out.push(fullPath);
        }
      }
    }
  };

  ipcMain.handle(TianwenIpc.SelectKbUploadFiles, async (event) => {
    return await openUploadDialog(event, {
      title: '选择要上传的文档',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '文档', extensions: [...KB_UPLOAD_EXTENSIONS] }],
    });
  });

  ipcMain.handle(TianwenIpc.SelectKbUploadFolder, async (event) => {
    const folders = await openUploadDialog(event, {
      title: '选择要上传的文件夹',
      properties: ['openDirectory'],
    });
    if (folders.length === 0) return [];
    const files: string[] = [];
    collectFolderFiles(folders[0], 0, files);
    return files;
  });

  ipcMain.handle(
    TianwenIpc.Search,
    async (_event, request: TianwenSearchRequest) => {
      const config = getConfig(getStore());
      if (!config?.apiKey) {
        return { success: false, message: '未配置天问 API key' };
      }
      return await searchKnowledge(config, request);
    },
  );

  ipcMain.handle(
    TianwenIpc.BuildDocumentLink,
    (_event, documentId: string) => {
      const config = getConfig(getStore());
      const baseUrl = (config?.baseUrl || TIANWEN_DEFAULT_BASE_URL).replace(/\/api\/v\d+$/, '');
      return `${baseUrl}/document/${documentId}`;
    },
  );

  // —— 知识库浏览（能力四：资料库「知识库」tab）——
  //
  // 全部只读 HTTP 调用，不触碰 OpenClaw 网关配置。

  ipcMain.handle(TianwenIpc.GetKbDetail, async (_event, kbId: string) => {
    const config = getConfig(getStore());
    if (!config?.apiKey) return null;
    return await getKbDetail(config, kbId);
  });

  ipcMain.handle(
    TianwenIpc.ListKbDocuments,
    async (_event, request: TianwenKbDocumentsRequest) => {
      const config = getConfig(getStore());
      if (!config?.apiKey) {
        return { success: false, message: '未配置天问 API key', data: [], total: 0 };
      }
      return await listKbDocuments(config, request);
    },
  );

  ipcMain.handle(TianwenIpc.GetKbDocument, async (_event, documentId: string) => {
    const config = getConfig(getStore());
    if (!config?.apiKey) return null;
    return await getKbDocument(config, documentId);
  });

  // 删除知识库文档及其解析结果（「已解析」条目的删除解析自救口）：
  // 纯客户端级联是天问端 DELETE /knowledge/:id（后端清切片与向量，同步跑完才响应）；
  // 本地状态由删除解析流程的绑定重置完成（knowledgeAudit.resetCloudBinding），这里不触碰本地数据。
  ipcMain.handle(TianwenIpc.DeleteKbDocument, async (_event, documentId: string) => {
    const config = getConfig(getStore());
    if (!config?.apiKey) {
      return { success: false, message: '未配置天问 API key' };
    }
    return await deleteKbDocument(config, documentId);
  });

  ipcMain.handle(
    TianwenIpc.ListKbDocumentChunks,
    async (_event, documentId: string, page?: number, pageSize?: number) => {
      const config = getConfig(getStore());
      if (!config?.apiKey) {
        return { success: false, message: '未配置天问 API key', data: [], total: 0 };
      }
      return await listKbDocumentChunks(config, documentId, page ?? 1, pageSize ?? 25);
    },
  );

  ipcMain.handle(TianwenIpc.ListKbTags, async (_event, kbId: string) => {
    const config = getConfig(getStore());
    if (!config?.apiKey) return [];
    return await listKbTags(config, kbId);
  });

  ipcMain.handle(
    TianwenIpc.DownloadKbDocument,
    async (_event, documentId: string, fileName?: string) => {
      const config = getConfig(getStore());
      if (!config?.apiKey) {
        return { success: false, message: '未配置天问 API key' };
      }
      // 落盘到用户可见的 NextWork 下载目录；取不到时由 downloadKbDocument 回退临时目录。
      return await downloadKbDocument(config, documentId, fileName, {
        targetDir: resolveDownloadTargetDir(deps),
      });
    },
  );

  ipcMain.handle(
    TianwenIpc.PreviewKbDocument,
    async (_event, documentId: string) => {
      const config = getConfig(getStore());
      if (!config?.apiKey) {
        return { success: false, message: '未配置天问 API key' };
      }
      return await previewKbDocument(config, documentId);
    },
  );

  ipcMain.handle(
    TianwenIpc.GetKbWikiIndex,
    async (_event, kbId: string, options?: { types?: string[]; limit?: number; cursor?: string }) => {
      const config = getConfig(getStore());
      if (!config?.apiKey) return null;
      return await getKbWikiIndex(config, kbId, options);
    },
  );

  ipcMain.handle(
    TianwenIpc.GetKbWikiPageList,
    async (_event, request: TianwenWikiPageListRequest) => {
      const config = getConfig(getStore());
      if (!config?.apiKey) return { pages: [], total: 0 };
      return await listKbWikiPages(config, request);
    },
  );

  ipcMain.handle(
    TianwenIpc.GetKbWikiLog,
    async (_event, request: TianwenWikiLogRequest) => {
      const config = getConfig(getStore());
      if (!config?.apiKey) return { entries: [] };
      return await getKbWikiLog(config, request);
    },
  );

  ipcMain.handle(
    TianwenIpc.GetKbWikiPage,
    async (_event, kbId: string, slug: string) => {
      const config = getConfig(getStore());
      if (!config?.apiKey) return null;
      return await getKbWikiPage(config, kbId, slug);
    },
  );

  ipcMain.handle(
    TianwenIpc.SearchKbWiki,
    async (_event, kbId: string, query: string) => {
      const config = getConfig(getStore());
      if (!config?.apiKey) return [];
      return await searchKbWiki(config, kbId, query);
    },
  );

  ipcMain.handle(TianwenIpc.GetKbWikiStats, async (_event, kbId: string) => {
    const config = getConfig(getStore());
    if (!config?.apiKey) return null;
    return await getKbWikiStats(config, kbId);
  });

  ipcMain.handle(
    TianwenIpc.GetKbWikiGraph,
    async (_event, request: TianwenWikiGraphRequest) => {
      const config = getConfig(getStore());
      if (!config?.apiKey) {
        return { nodes: [], edges: [] };
      }
      return await getKbWikiGraph(config, request);
    },
  );
}
