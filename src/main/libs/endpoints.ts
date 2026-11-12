import { app } from 'electron';

import { buildEnterpriseRefreshTokenUrl } from '../../shared/auth/enterpriseAuth';
import { HtmlSharePublicRoute } from '../../shared/htmlShare/constants';
import { normalizeNextworkApiEnv } from '../../shared/runtimeEnvironment';
import { APP_PROFILE } from '../appConstants';
import type { SqliteStore } from '../sqliteStore';

let cachedTestMode: boolean | null = null;
let storeInstance: SqliteStore | null = null;

/**
 * Read testMode from store and cache it.
 * Call once at startup and again whenever app_config changes.
 *
 * Production builds additionally normalize the persisted flag back to false:
 * a leftover testMode (written by an older build, or carried over from a test
 * home) is what drags a production install onto the test backends in the first
 * place — and once the update source follows it, the app auto-upgrades itself
 * to the test package and no amount of reinstalling fixes it (2026-10-12 field
 * case). `isTestModeEnabled()` already ignores the flag on prod; writing it back
 * also keeps the settings toggle locked and stops a downgrade or a home
 * migration from resurrecting it.
 */
export function refreshEndpointsTestMode(store: SqliteStore): void {
  storeInstance = store;
  const appConfig = store.get<any>('app_config');
  cachedTestMode = appConfig?.app?.testMode === true;

  if (APP_PROFILE === 'prod' && cachedTestMode) {
    try {
      store.set('app_config', {
        ...appConfig,
        app: { ...appConfig.app, testMode: false },
      });
      cachedTestMode = false;
      console.warn('[Endpoints] Production profile reset a persisted testMode to false.');
    } catch (error) {
      console.error('[Endpoints] Failed to reset the persisted testMode:', error);
    }
  }
}

export const getExplicitApiEnv = () => {
  const explicitApiEnv = normalizeNextworkApiEnv(process.env.NEXTWORK_API_ENV);
  if (explicitApiEnv) return explicitApiEnv;
  if (APP_PROFILE === 'test') return 'test';
  return null;
};

/**
 * Whether the app is in test mode.
 * NEXTWORK_API_ENV wins when provided. Production builds (APP_PROFILE==='prod')
 * ignore the persisted testMode outright; every other profile keeps it as a
 * legacy fallback for existing installs and manual settings.
 */
export const isTestModeEnabled = (): boolean => {
  const explicitApiEnv = getExplicitApiEnv();
  if (explicitApiEnv) {
    return explicitApiEnv === 'test';
  }

  // 生产包不吃持久化的 testMode。一份本地残留（老版本写下的，或从测试 home
  // 带过来的）会把整个生产包拽到测试域名——更新源也在其中，于是"检查更新"
  // 从测试服务器拉回测试包并自动装上，此后删缓存、卸载重装都解不开，只有
  // 升级才能跳出（2026-10-12 客户现场）。这里与 isEnterpriseAuthTestMode()
  // 的保护对齐；dev / dev-prod / test 三种 profile 行为不变。
  if (APP_PROFILE === 'prod') {
    return false;
  }

  return cachedTestMode ?? !app.isPackaged;
};

// Enterprise auth endpoints should not inherit persisted testMode in packaged apps.
// This prevents production builds from silently calling test services.
export const isEnterpriseAuthTestMode = (): boolean => {
  const explicitApiEnv = getExplicitApiEnv();
  if (explicitApiEnv) {
    return explicitApiEnv === 'test';
  }

  return !app.isPackaged && isTestModeEnabled();
};

/**
 * Server API base URL — switches based on testMode.
 * Used for auth exchange/refresh, models, proxy, etc.
 *
 * 优先使用 NewAPI 配置中的 apiUrl，如果没有则使用默认地址
 */
export const getServerApiBaseUrl = (): string => {
  // 尝试从 newapi_config 中获取 apiUrl
  if (storeInstance) {
    try {
      const newapiConfig = storeInstance.get<{ apiKey: string; apiUrl: string }>('newapi_config');
      if (newapiConfig?.apiUrl) {
        console.log('[Endpoints] Using NewAPI apiUrl:', newapiConfig.apiUrl);
        return newapiConfig.apiUrl;
      }
    } catch (error) {
      console.error('[Endpoints] Failed to get newapi_config:', error);
    }
  }

  // 回退到默认地址
  const defaultUrl = isEnterpriseAuthTestMode()
    ? 'https://lobsterai-server.inner.youdao.com'
    : 'https://lobsterai-server.youdao.com';
  console.log('[Endpoints] Using default URL:', defaultUrl);
  return defaultUrl;
};

/**
 * App business backend base URL.
 * This must stay on the LobsterAI/NextClaw service domain and must not be
 * overridden by user-supplied NewAPI model endpoints.
 */
export const getAppBackendBaseUrl = (): string => {
  return isTestModeEnabled()
    ? 'https://nextclaw-server-test.maas.com.cn'
    : 'https://nextclaw-server.maas.com.cn';
};

/**
 * 云平台 Agent-CLI 后端(企业人员管理 + 账单统计)。
 * 独立域名,既不是 nextclaw-server,也不能被 newapi_config 覆盖。
 *
 * 用 isEnterpriseAuthTestMode() 而不是 isTestModeEnabled():这个后端吃的是
 * 登录换来的 token,必须与 zs-admin 的登录/登出链路同环境。否则打包版里残留的
 * 本地 testMode 会把 CLI 指向测试域名,拿生产 token 去调 → 权限/登录失败。
 */
export const getNextclawAdminBaseUrl = (): string => (
  isEnterpriseAuthTestMode()
    ? 'https://zs-admin-test.maas.com.cn'
    : 'https://zs-admin.maas.com.cn'
);

/**
 * 企业登录态的刷新令牌 URL（必须与登录/登出同环境同域）。
 *
 * 真实契约是 `POST /admin-api/system/auth/refresh-token?refreshToken=<token>`
 * —— 不是 `/auth/refresh`（该路径不存在），且 refreshToken 只能走 query。
 * 详见 `shared/auth/enterpriseAuth.ts` 的 `EnterpriseRefreshTokenError` 注释。
 */
export const getEnterpriseRefreshTokenUrl = (refreshToken: string): string =>
  buildEnterpriseRefreshTokenUrl(getNextclawAdminBaseUrl(), refreshToken);

/**
 * 分享服务(自研 nextclaw-server)——必须独立函数,禁止复用 getServerApiBaseUrl()
 * (那个会被 newapi_config.apiUrl 覆盖,指向错误的域名),也不受 LLM 代理配置影响。
 */
export const getShareApiBaseUrl = (): string => (
  isTestModeEnabled()
    ? 'https://nextclaw-server-test.maas.com.cn'
    : 'https://nextclaw-server.maas.com.cn'
);

export const getHtmlSharePublicBaseUrl = (): string => {
  // 2026-11-04 修正：这里拼的是用户浏览器打开的分享公开链接（/s/{shareId}），
  // 必须用分享服务自己的域名（getShareApiBaseUrl，见上方注释）。旧实现误用
  // getServerApiBaseUrl() —— 登录后 baseUrl 被 newapi_config.apiUrl 覆盖成
  // model-api-test.maas.com.cn，分享链接会指到 New-API 域名，点开 404。
  return `${getShareApiBaseUrl()}${HtmlSharePublicRoute.Root}`;
};

/**
 * Custom skill store URL — switches based on testMode.
 */
export const getCustomSkillStoreUrl = (): string => {
  return `${getAppBackendBaseUrl()}/api/skills/list`;
};

/**
 * 获取模型列表 URL — 与渲染进程保持一致
 */
export const getModelChannelsUrl = (): string => {
  return `${getAppBackendBaseUrl()}/api/platform/modellist`;
};

// 自动更新 - NextClaw custom backend
export const getUpdateCheckUrl = (): string => (
  isTestModeEnabled()
    ? 'https://nextclaw-server-test.maas.com.cn/api/check-update'
    : 'https://nextclaw-server.maas.com.cn/api/check-update'
);

export const getManualUpdateCheckUrl = (): string => getUpdateCheckUrl();

export const getFallbackDownloadUrl = (): string => (
  isTestModeEnabled()
    ? 'https://nextclaw-server-test.maas.com.cn/download-list'
    : 'https://nextclaw-server.maas.com.cn/download-list'
);

export const getSkillStoreUrl = (): string => (
  `${getAppBackendBaseUrl()}/api/skills/all`
);

// Portal 页面
// 2026-10-26：这里原本有 getPortalTasksUrl()，指向网易域名
// (lobsterai.youdao.com / lobsterai.inner.youdao.com 的 /portal#/profile/detail?tab=tasks)。
// 全仓库已无调用者，且属于网易门户入口，直接删除。

export const getKitStoreUrl = (): string => (
  isTestModeEnabled()
    ? 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/test/kit-store'
    : 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/prod/kit-store'
);
