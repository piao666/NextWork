/**
 * 版本升级后重置 MCP / 钉钉的「连接态」数据。
 *
 * 为什么需要（2026-09-27，用户反馈：每次版本更新或重装后 MCP 显示已连接但连不上）：
 *
 * 1. MCP 的连接状态是**持久化**的 —— `nextclaw.sqlite.mcp_launch_resolutions`
 *    记着 `status=ready` 与 `install_dir`。升级/重装后磁盘上的托管安装目录
 *    (`<userData>/openclaw/mcp-packages/...`) 已被替换掉，表却还说 ready，
 *    界面照旧显示「已优化/已连接」，引擎一启动就找不到入口文件。
 * 2. 远程 MCP 的 OAuth 令牌（明文 JSON）躺在引擎 state 库的 `mcp_oauth_stores`
 *    里，过期后凭证文件仍在 —— 卡片说已连接，每次调用 401。
 * 3. 钉钉同理：`dingtalk-token.enc` 与 dws 登录态跨版本残留。
 *
 * 边界（用户 2026-09-27 拍板）：
 * - `mcp_servers`（用户自配条目 + 企查查 API Key）与 `im_config`（渠道机器人
 *   clientId/secret）**保留** —— 用户只需重连，不必重新配置。
 * - `mcp-bridge-secret` / `gateway-token` / `cowork-proxy-token` **不动**：删它们
 *   会改变引擎配置 hash → 触发完整 preflight，拖慢启动，且与「连不上」无关。
 *
 * 门控沿用 `last-bundled-sync-version.json` 的范式
 * （见 openclawLocalExtensions.ts:1125-1190）：版本号变了才跑；主清理成功才写回
 * marker，失败留旧值下次重试。
 *
 * 调用时机（必须早于 `getMcpRuntime()`，否则清了内存里还是旧的）：
 * - 阶段 1 `resetMcpRuntimeFiles`：`initStore()` **之前**（库未打开，可安全删文件）
 * - 阶段 2 `resetMcpRuntimeStores`：`initStore()` 之后、MCP 实例化之前
 * - 阶段 3 `scheduleDingtalkDwsLogout`：gateway ready 之后（离开冷启动关键路径）
 */
import Database from 'better-sqlite3';
import { app } from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { clearDingtalkToken } from '../mcp/dingtalkTokenStore';
import { coworkLog } from './coworkLogger';
import { resetDingtalkDwsAuth } from './dingtalkDwsInstall';
import { removeDirTreeSafely } from './removeDirTreeSafely';

const TAG = 'mcp-upgrade-reset';

export const MCP_RESET_VERSION_FILE = 'mcp-reset-version.json';

export interface McpUpgradeResetPlan {
  appVersion: string;
  /** 上次重置时记录的版本；null = 从未记录过（含首次安装）。 */
  previousVersion: string | null;
  shouldReset: boolean;
}

interface McpResetState {
  version: string;
  resetAt: number;
}

const resetStatePath = (): string => path.join(app.getPath('userData'), MCP_RESET_VERSION_FILE);

const describeError = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const readResetState = (): McpResetState | null => {
  try {
    const raw = JSON.parse(fs.readFileSync(resetStatePath(), 'utf8')) as { version?: unknown; resetAt?: unknown };
    if (typeof raw.version !== 'string') {
      return null;
    }
    return { version: raw.version, resetAt: typeof raw.resetAt === 'number' ? raw.resetAt : 0 };
  } catch {
    return null;
  }
};

/** 版本号是否变了（决定这次启动要不要重置）。纯读，不改任何状态。 */
export const planMcpUpgradeReset = (): McpUpgradeResetPlan => {
  const appVersion = app.getVersion();
  const previous = readResetState();
  return {
    appVersion,
    previousVersion: previous?.version ?? null,
    shouldReset: previous?.version !== appVersion,
  };
};

/**
 * 写回版本标记。**只在主清理（阶段 1 + 阶段 2）成功后调用** —— 写早了会让一次
 * 失败的清理被永久跳过，写晚了会让每次启动都重删 `mcp-packages/`（MCP 反复重装）。
 */
export const markMcpUpgradeResetComplete = (plan: McpUpgradeResetPlan): void => {
  try {
    const file = resetStatePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: plan.appVersion, resetAt: Date.now() }, null, 2), 'utf8');
  } catch (err) {
    coworkLog('WARN', TAG, `无法写入重置标记（下次启动会重试）：${describeError(err)}`);
  }
};

const removeFileIfExists = (file: string, removed: string[]): void => {
  try {
    // statSync 而非 existsSync：目录同名时不该走 unlink。
    if (!fs.statSync(file).isFile()) return;
    fs.unlinkSync(file);
    removed.push(path.basename(file));
  } catch {
    // 不存在 / 被占用 / 权限不足 —— 一律 best effort。
  }
};

const removeDirIfExists = (dir: string, removed: string[]): void => {
  try {
    if (!fs.statSync(dir).isDirectory()) return;
  } catch {
    return;
  }
  // removeDirTreeSafely 内部用 lstat，遇到 junction/symlink 只 unlink 不进入 ——
  // 这里必须用它：插件目录里的 node_modules/openclaw junction 会把朴素 rm 变成
  // 「删掉整个引擎」（见 removeDirTreeSafely.ts 文件头的事故说明）。
  removeDirTreeSafely(dir);
  removed.push(`${path.basename(dir)}/`);
};

/**
 * 阶段 1：删可再生成的**文件**。必须在 `initStore()` 之前跑（库句柄还没建）。
 * 全部 best effort —— 删不掉不阻塞启动，也不会阻止 marker 写入。
 */
export const resetMcpRuntimeFiles = (plan: McpUpgradeResetPlan): void => {
  const userData = app.getPath('userData');
  const removed: string[] = [];

  // 钉钉 A 轨令牌（safeStorage 加密）。
  if (fs.existsSync(path.join(userData, 'dingtalk-token.enc'))) {
    removed.push('dingtalk-token.enc');
  }
  clearDingtalkToken();

  // dws 旧版令牌（新版在系统 keychain/DPAPI，由阶段 3 的 auth logout 处理）。
  // 只删这一个文件 —— `~/.dws` 里还有 dws 自己的配置，不能整个删。
  removeFileIfExists(path.join(os.homedir(), '.dws', '.data'), removed);

  // npx 型 MCP 的托管安装目录：表里的 install_dir 指向这里，升级后已失效。
  removeDirIfExists(path.join(userData, 'openclaw', 'mcp-packages'), removed);

  // 动态生成的 stdio MCP 脚本（dingtalk-mcp-gateway-server.mjs 等），
  // 下次 config sync 会幂等重建。
  removeDirIfExists(path.join(userData, 'mcp-bridge'), removed);

  coworkLog(
    'INFO',
    TAG,
    `版本 ${plan.previousVersion ?? '(首次)'} → ${plan.appVersion}：阶段 1 已清理 ${
      removed.join('、') || '（无可清理项）'
    }`,
  );
};

/** 引擎 state 库里存远程 MCP OAuth 令牌的表（按需创建，删前必须查存在性）。 */
const ENGINE_MCP_OAUTH_TABLES = ['mcp_oauth_stores', 'mcp_oauth_pending_authorizations'];

const clearEngineMcpOAuthStores = (engineStateDir: string): number => {
  const dbPath = path.join(engineStateDir, 'state', 'openclaw.sqlite');
  try {
    if (!fs.existsSync(dbPath)) {
      return 0;
    }
  } catch {
    return 0;
  }

  let db: Database.Database | null = null;
  try {
    // gateway 尚未 spawn（阶段 2 远早于 `ensureOpenClawRunningForCowork()`），无人占用。
    db = new Database(dbPath);
    const existing = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
        row => row.name,
      ),
    );
    let changes = 0;
    for (const table of ENGINE_MCP_OAUTH_TABLES) {
      if (!existing.has(table)) continue;
      changes += db.prepare(`DELETE FROM ${table}`).run().changes;
    }
    return changes;
  } catch (err) {
    coworkLog('WARN', TAG, `清理引擎侧 MCP OAuth 令牌失败（不影响启动）：${describeError(err)}`);
    return 0;
  } finally {
    try {
      db?.close();
    } catch {
      // 关闭失败无所谓，进程退出时自然释放。
    }
  }
};

/**
 * 阶段 2：清**数据库**里的连接态。`nextclawDb` 是 `SqliteStore.getDatabase()`。
 *
 * - `mcp_launch_resolutions`：假的 ready 状态 + 失效 install_dir 指针 ← 根治
 *   「显示已连接但连不上」的关键。`mcp_servers` **不删**（用户条目保留）。
 * - 引擎 state 库的 `mcp_oauth_stores`：过期/失效的远程 MCP OAuth 令牌。
 */
export const resetMcpRuntimeStores = (nextclawDb: Database.Database, engineStateDir: string): void => {
  let resolutions = 0;
  try {
    resolutions = nextclawDb.prepare('DELETE FROM mcp_launch_resolutions').run().changes;
  } catch (err) {
    coworkLog('WARN', TAG, `清理 mcp_launch_resolutions 失败：${describeError(err)}`);
  }

  const oauthRows = clearEngineMcpOAuthStores(engineStateDir);

  coworkLog(
    'INFO',
    TAG,
    `阶段 2 已重置连接态：mcp_launch_resolutions=${resolutions} 行，mcp_oauth_stores=${oauthRows} 行（mcp_servers 条目已保留）`,
  );
};

/**
 * 阶段 3：清 dws（钉钉 B 轨）登录态 —— 令牌在系统 keychain/DPAPI，只能靠
 * `dws auth logout` 撤销。
 *
 * **必须离开冷启动路径**：该调用会 spawn 外部进程（15s 超时上限），且 Windows 上
 * 会闪一个控制台窗口；放在启动早期会让窗口卡出「Electron 未响应」。
 * fire-and-forget，失败只记日志 —— 不因此回退版本标记。
 */
export const scheduleDingtalkDwsLogout = (delayMs = 3000): void => {
  setTimeout(() => {
    void resetDingtalkDwsAuth()
      .then(result => {
        coworkLog('INFO', TAG, `阶段 3 dws 登录态重置：${result.message}`);
      })
      .catch(err => {
        coworkLog('WARN', TAG, `阶段 3 dws 登录态重置异常：${describeError(err)}`);
      });
  }, delayMs);
};