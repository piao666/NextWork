import { app } from 'electron';

import { HtmlSharePublicRoute } from '../../shared/htmlShare/constants';
import { normalizeNextworkApiEnv } from '../../shared/runtimeEnvironment';
import { APP_PROFILE } from '../appConstants';
import type { SqliteStore } from '../sqliteStore';

let cachedTestMode: boolean | null = null;
let storeInstance: SqliteStore | null = null;

/**
 * Read testMode from store and cache it.
 * Call once at startup and again whenever app_config changes.
 */
export function refreshEndpointsTestMode(store: SqliteStore): void {
  storeInstance = store;
  const appConfig = store.get<any>('app_config');
  cachedTestMode = appConfig?.app?.testMode === true;
}

export const getExplicitApiEnv = () => {
  const explicitApiEnv = normalizeNextworkApiEnv(process.env.NEXTWORK_API_ENV);
  if (explicitApiEnv) return explicitApiEnv;
  if (APP_PROFILE === 'test') return 'test';
  return null;
};

/**
 * Whether the app is in test mode.
 * NEXTWORK_API_ENV wins when provided. Persisted testMode is kept as a legacy
 * fallback for existing installs and manual settings.
 */
export const isTestModeEnabled = (): boolean => {
  const explicitApiEnv = getExplicitApiEnv();
  if (explicitApiEnv) {
    return explicitApiEnv === 'test';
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
 * 分享服务(自研 nextclaw-server)——必须独立函数,禁止复用 getServerApiBaseUrl()
 * (那个会被 newapi_config.apiUrl 覆盖,指向错误的域名),也不受 LLM 代理配置影响。
 */
export const getShareApiBaseUrl = (): string => (
  isTestModeEnabled()
    ? 'https://nextclaw-server-test.maas.com.cn'
    : 'https://nextclaw-server.maas.com.cn'
);

export const getHtmlSharePublicBaseUrl = (): string => {
  return `${getServerApiBaseUrl()}${HtmlSharePublicRoute.Root}`;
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
const PORTAL_BASE_TEST = 'https://lobsterai.inner.youdao.com/portal#';
const PORTAL_BASE_PROD = 'https://lobsterai.youdao.com/portal#';

const getPortalBase = (): string => isTestModeEnabled() ? PORTAL_BASE_TEST : PORTAL_BASE_PROD;

export const getPortalTasksUrl = (): string => `${getPortalBase()}/profile/detail?tab=tasks`;

export const getKitStoreUrl = (): string => (
  isTestModeEnabled()
    ? 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/test/kit-store'
    : 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/prod/kit-store'
);
