import { ipcMain } from 'electron';

import { SkillCatalog } from '../../../shared/skills/constants';
import { updatePluginSkillIdsFromReport } from '../../skills';
import type { OpenClawSkillStatusEntry, SkillManager } from '../../skills/skillManager';
import {
  fetchDistributionKeysOnce,
  filterEncryptedMarketplaceByEntitlement,
  getDistributionKeyring,
} from '../../skills/skillDistributionKeys';

export interface SkillHandlerDeps {
  getSkillManager: () => SkillManager;
  getSkillStoreUrl: () => string;
  /** 11-12 技能加密列表过滤:登录态 token(getAuthTokens().accessToken),未登录返回空串。 */
  getAuthorizationToken: () => string;
  /** 11-12 §4.5:重置密钥后立即重物化 openclaw 运行时内置技能所需的 runtimeRoot 来源。 */
  getOpenClawRuntimeRoot: () => string | null;
  getOpenClawRuntimeAdapter: () => {
    connectGatewayIfNeeded: () => Promise<void>;
    getEngineStatusSnapshot: () => { phase: string };
    getGatewayClient: () => {
      request: <T = Record<string, unknown>>(
        method: string,
        params?: unknown,
        opts?: { timeoutMs?: number },
      ) => Promise<T>;
    } | null;
  } | null;
}

export function registerSkillHandlers(deps: SkillHandlerDeps): void {
  const { getSkillManager, getSkillStoreUrl, getAuthorizationToken, getOpenClawRuntimeRoot, getOpenClawRuntimeAdapter } = deps;

  ipcMain.handle('skills:list', () => {
    try {
      const manager = getSkillManager();
      const skills = manager.listSkills().filter(skill => skill.id !== SkillCatalog.Id);
      return {
        success: true,
        skills,
        availableCount: manager.getSkillCatalogEntryCount(),
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to load skills' };
    }
  });

  ipcMain.handle('skills:setEnabled', async (_event, options: { id: string; enabled: boolean }) => {
    try {
      const manager = getSkillManager();
      const skill = manager.listSkills().find(candidate => candidate.skillKey === options.id);
      if (!skill) {
        return { success: false, error: `Skill not found: ${options.id}` };
      }
      const skills = manager.setSkillEnabled(skill.skillKey, options.enabled);
      try {
        const adapter = getOpenClawRuntimeAdapter();
        if (adapter) {
          await adapter.connectGatewayIfNeeded();
          const client = adapter.getGatewayClient();
          if (client) {
            await client.request(
              'skills.update',
              { skillKey: skill.skillKey, enabled: options.enabled },
              { timeoutMs: 10_000 },
            );
          }
        }
      } catch (ocError) {
        console.warn('[skills] Failed to sync enabled state to OpenClaw:', ocError);
      }
      return { success: true, skills };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to update skill' };
    }
  });

  ipcMain.handle('skills:delete', async (_event, id: string) => {
    try {
      const manager = getSkillManager();
      const skill = manager.listSkills().find(candidate => candidate.skillKey === id);
      if (!skill) {
        return { success: false, error: `Skill not found: ${id}` };
      }
      const skills = await manager.deleteSkill(skill.skillKey);
      return { success: true, skills };
    } catch (error) {
      console.error('[skills] Failed to delete skill:', id, error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to delete skill' };
    }
  });

  // marketplaceId：从市场安装时渲染层带上的市场条目 id。主进程用它把「市场 id →
  // 落地技能 key」这条绑定记进 skills_state（包内 SKILL.md 的 name 可能与市场 id
  // 完全不同，2026-10-28 openpods）。本地导入不传。
  // 11-12：marketMeta 为市场密文包元数据(服务端 §14.6 契约字段;installDir
  // 是 AAD 三方契约的客户端侧输入)。旧市场记录不传 → 明文包流程零变化。
  ipcMain.handle('skills:download', async (
    _event,
    source: string,
    marketplaceId?: string,
    marketMeta?: { encrypted?: boolean; keyId?: string; installDir?: string },
  ) => {
    return getSkillManager().downloadSkill(source, marketplaceId, marketMeta);
  });

  ipcMain.handle('skills:upgrade', async (_event, skillKey: string, downloadUrl: string, marketplaceId?: string) => {
    const manager = getSkillManager();
    const skill = manager.listSkills().find(candidate => candidate.skillKey === skillKey);
    if (!skill) {
      return { success: false, error: `Skill not found: ${skillKey}` };
    }
    return manager.upgradeSkill(skill.skillKey, downloadUrl, marketplaceId);
  });

  ipcMain.handle('skills:confirmInstall', async (_event, pendingId: string, action: string) => {
    const validActions = ['install', 'installDisabled', 'cancel'];
    if (!validActions.includes(action)) {
      return { success: false, error: 'Invalid action' };
    }
    return getSkillManager().confirmPendingInstall(
      pendingId,
      action as 'install' | 'installDisabled' | 'cancel'
    );
  });

  // 11-12 §4.5:重置技能解密密钥(锁定态入口)——生成新主钥,bundled 技能删除
  // 目录并立即重物化(runtimeRoot 由本层提供),marketplace 技能留锁定态引导重装。
  ipcMain.handle('skills:resetEncryptedKey', async () => {
    try {
      const result = await getSkillManager().resetEncryptedSkillsWithNewMasterKey(
        getOpenClawRuntimeRoot(),
      );
      return {
        success: result.reset,
        rematerialized: result.rematerialized,
        locked: result.locked,
        ...(result.error ? { error: result.error } : {}),
      };
    } catch (error) {
      return {
        success: false,
        rematerialized: [],
        locked: [],
        error: error instanceof Error ? error.message : 'Failed to reset the skill decryption key',
      };
    }
  });

  ipcMain.handle('skills:getRoot', () => {
    try {
      const root = getSkillManager().getSkillsRoot();
      return { success: true, path: root };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to resolve skills root' };
    }
  });

  ipcMain.handle('skills:getBundledSource', (_event, skillId: string) => {
    try {
      const bundledPath = getSkillManager().getBundledSkillSource(skillId);
      if (!bundledPath) {
        return { success: false, error: `Bundled skill not found: ${skillId}` };
      }
      return { success: true, path: bundledPath };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to resolve bundled skill source' };
    }
  });

  ipcMain.handle('skills:autoRoutingPrompt', () => {
    try {
      const prompt = getSkillManager().buildAutoRoutingPrompt();
      return { success: true, prompt };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to build auto-routing prompt' };
    }
  });

  ipcMain.handle('skills:getConfig', (_event, skillId: string) => {
    return getSkillManager().getSkillConfig(skillId);
  });

  ipcMain.handle('skills:setConfig', (_event, skillId: string, config: Record<string, string>) => {
    return getSkillManager().setSkillConfig(skillId, config);
  });

  ipcMain.handle('skills:getEmailAccountsConfig', (_event, skillId: string) => {
    return getSkillManager().getEmailAccountsConfig(skillId);
  });

  ipcMain.handle('skills:setEmailAccountsConfig', (_event, skillId: string, config: Parameters<SkillManager['setEmailAccountsConfig']>[1]) => {
    return getSkillManager().setEmailAccountsConfig(skillId, config);
  });

  ipcMain.handle('skills:testEmailAccountConnectivity', async (
    _event,
    skillId: string,
    account: Parameters<SkillManager['testEmailAccountConnectivity']>[1]
  ) => {
    return getSkillManager().testEmailAccountConnectivity(skillId, account);
  });

  ipcMain.handle('skills:testEmailConnectivity', async (
    _event,
    skillId: string,
    config: Record<string, string>
  ) => {
    return getSkillManager().testEmailConnectivity(skillId, config);
  });

  // TODO(cxy): 社区 youdao 市场代码，等后端接好即删。后端接口文档见 skill.ts 顶部注释。
  ipcMain.handle('skills:fetchMarketplace', async () => {
    const url = getSkillStoreUrl();
    console.log(`[SkillMarketplace] fetching from: ${url}`);
    try {
      const https = await import('https');
      const data = await new Promise<string>((resolve, reject) => {
        // 11-12 技能加密列表过滤:登录态带 Authorization 头,服务端据此判定
        // 用户授权(平台级∪企业∪个人)并过滤加密技能;未登录不带(服务端
        // 静默返回仅明文技能,不报错)。
        const headers: Record<string, string> = {};
        const authToken = getAuthorizationToken();
        if (authToken) {
          headers.Authorization = `Bearer ${authToken}`;
        }
        const req = https.get(url, { timeout: 10000, headers }, (res) => {
          if (res.statusCode !== 200) {
            reject(new Error(`HTTP ${res.statusCode}`));
            res.resume();
            return;
          }
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => { body += chunk; });
          res.on('end', () => resolve(body));
          res.on('error', reject);
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout')); });
      });
      // 11-19 企业授权可见性(第二道门):服务端列表过滤是第一道门;这里按
      // 当前登录的分发钥授权集再滤一次——加密条目(encrypted===true)的
      // keyId 不在 keyring → 隐藏。兜住行数据滞后(encrypted/key_id/install_dir
      // 是手工维护的列,重传上架时可能缺失)、服务端过滤延迟等一切上游缺口。
      // 钥匙全量拉取 best-effort:成功(fetched:true,缓存已 REPLACE 为当前
      // 登录授权集)才过滤;失败(离线降级)原样返回——离线装机沿用缓存是
      // 既定语义,可见性跟随同一口径。仅当列表含加密条目时才拉(明文列表
      // 零额外请求)。
      let payload = data;
      try {
        const parsed = JSON.parse(data) as { data?: { marketplace?: unknown[] } };
        const marketplace = parsed?.data?.marketplace;
        if (
          Array.isArray(marketplace)
          && marketplace.some((entry) =>
            !!entry && typeof entry === 'object' && (entry as { encrypted?: unknown }).encrypted === true)
        ) {
          const keyFetch = await fetchDistributionKeysOnce({ forceFull: true });
          if (keyFetch.fetched) {
            const filtered = filterEncryptedMarketplaceByEntitlement(marketplace, getDistributionKeyring());
            if (filtered.length !== marketplace.length) {
              console.log(`[SkillMarketplace] 加密技能授权过滤: 隐藏 ${marketplace.length - filtered.length} 条未授权加密技能`);
            }
            parsed.data!.marketplace = filtered;
            payload = JSON.stringify(parsed);
          }
        }
        const skills = parsed?.data?.marketplace;
        if (Array.isArray(skills)) {
          console.log(`[SkillMarketplace] received ${skills.length} skills, sample:`,
            skills.slice(0, 3).map((s: any) => ({
              id: s.id,
              name: s.name,
              nameZh: s.nameZh,
              description: s.description,
            })));
        }
      } catch { /* not json or unexpected shape */ }
      return { success: true, data: payload };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to fetch skill marketplace' };
    }
  });



  ipcMain.handle('skills:refreshPluginSkillIds', async () => {
    try {
      const adapter = getOpenClawRuntimeAdapter();
      if (!adapter) {
        return { success: false, error: 'OpenClaw runtime not available' };
      }
      // 引擎就绪闸（2026-09-24）：本 IPC 过去无条件 connectGatewayIfNeeded，而渲染层
      // App 一挂载就会调它——于是网关被 fork 在主进程 startup 配置同步之前，那一炮缺
      // openclaw.json 引用的密钥，同步一到就判 envChanged 把刚 ready 的网关整杀重启
      // （冷启动实测多出一次完整引擎启动）。未就绪时报 not-ready，渲染层改为订阅引擎
      // 状态、running 后再来刷新（见 renderer/App.tsx 同名注释）。
      //
      // 只认 running：引擎构造完就处于 ready（"运行时组件在位"，网关尚未 fork），
      // 放行它等于闸门形同虚设——这是本 IPC 最早的那一炮，正是要挡的场景。
      // 与 ipcHandlers/scheduledTask/handlers.ts 的同名判据保持一致。
      const phase = adapter.getEngineStatusSnapshot().phase;
      if (phase !== 'running') {
        return { success: false, error: 'engine-not-ready' };
      }
      await adapter.connectGatewayIfNeeded();
      const client = adapter.getGatewayClient();
      if (!client) {
        return { success: false, error: 'Gateway client not connected' };
      }
      const report = await client.request<{ skills: OpenClawSkillStatusEntry[] }>('skills.status', {}, { timeoutMs: 10_000 });
      const sm = getSkillManager();
      updatePluginSkillIdsFromReport(sm, report as any);
      sm.syncSkillCatalogFromOpenClaw(report.skills);
      return { success: true, pluginSkillIds: [...sm.getPluginSkillIds()] };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Refresh failed' };
    }
  });
}
