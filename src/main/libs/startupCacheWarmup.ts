import {
  LOBSTERAI_CLIENT_CAPABILITIES,
  LOBSTERAI_CLIENT_CAPABILITIES_HEADER,
  LOBSTERAI_CLIENT_VERSION_HEADER,
} from '../../shared/providers/modelRuntimeProfiles';
import { authQuotaGateStateFromQuota, normalizeAuthQuota } from '../authQuota';
import {
  type ServerModelMetadataInput,
  updateServerModelMetadata,
} from './claudeSettings';
import {
  isBusinessApiOnCooldown,
  noteBusinessApiMeltdown,
} from './businessApiMeltdown';

export type ServerModelEntry = ServerModelMetadataInput;

export type StartupCacheWarmupDeps = {
  serverBaseUrl: string;
  fetchWithAuth: (url: string, options?: RequestInit) => Promise<Response>;
  appendKeyfromQuery: (url: string) => string;
  cachedSubscriptionStatus: string;
  clientVersion: string;
  t: (key: string) => string;
  // 模型列表抓取器：走与 renderer getModels IPC 同款、实测可用的 platform/modellist
  // 端点（net.fetch + 原始 accessToken + departmentId）。注意：绝不能用
  // getServerApiBaseUrl()/api/models/available —— 该 baseUrl 会被 newapi_config
  // 覆盖成 model-api-test.maas.com.cn，其 /api/models/available 返回非 {code,data}
  // 信封（code=undefined）→ updateServerModelMetadata 永不命中 → 启动同步只写
  // 1 个 primaryModel 进 openclaw.json → 网关按 1 模型加载 → run-preflight 闸门
  // 误判"缺模型"硬重启 ~47s。这里把抓取器注入进来，绕开那条坏路径。
  fetchServerModels: () => Promise<ServerModelEntry[]>;
};

export type StartupCacheWarmupResult = {
  subscriptionStatus: string;
  mediaGenerationEntitled: boolean;
};

const WARMUP_TIMEOUT = 5000;

export const buildServerModelCapabilityHeaders = (
  clientVersion: string,
): Record<string, string> => ({
  Accept: 'application/json',
  [LOBSTERAI_CLIENT_CAPABILITIES_HEADER]: LOBSTERAI_CLIENT_CAPABILITIES,
  [LOBSTERAI_CLIENT_VERSION_HEADER]: clientVersion,
});

/**
 * Pre-warm quota and model caches so provider resolution and config sync
 * see real server data instead of empty defaults.
 *
 * Without this, cachedSubscriptionStatus starts as 'free' and serverModelMetadataCache
 * is empty. resolveMatchedProvider then falls back to tryLobsteraiServerFallback
 * for every call, and the renderer's subsequent auth responses trigger redundant
 * syncOpenClawConfig calls during the gateway startup window.
 */
export async function runStartupCacheWarmup(deps: StartupCacheWarmupDeps): Promise<StartupCacheWarmupResult> {
  const {
    serverBaseUrl,
    fetchWithAuth,
    cachedSubscriptionStatus,
    t,
    fetchServerModels,
  } = deps;

  let subscriptionStatus = cachedSubscriptionStatus;
  let mediaGenerationEntitled = false;

  await Promise.allSettled([
    (async () => {
      try {
        if (isBusinessApiOnCooldown('user/quota')) return;
        const resp = await fetchWithAuth(`${serverBaseUrl}/api/user/quota`, {
          signal: AbortSignal.timeout(WARMUP_TIMEOUT),
        });
        if (resp.status === 404) noteBusinessApiMeltdown('user/quota');
        if (!resp.ok) {
          console.warn(`[Main] startup cache warmup: quota fetch non-OK (HTTP ${resp.status})`);
          return;
        }
        const body = (await resp.json()) as { code: number; data: Record<string, unknown> };
        if (body.code !== 0 || !body.data) return;
        const quota = normalizeAuthQuota(body.data, {
          freePlanName: t('authPlanFree'),
          standardPlanName: t('authPlanStandard'),
          fallbackSubscriptionStatus: cachedSubscriptionStatus,
        });
        const gateState = authQuotaGateStateFromQuota(quota);
        subscriptionStatus = gateState.subscriptionStatus;
        mediaGenerationEntitled = gateState.mediaGenerationEntitled;
        console.log(`[Main] startup cache warmup: subscription=${gateState.subscriptionStatus}, mediaEntitled=${gateState.mediaGenerationEntitled}`);
      } catch (err) {
        console.debug('[Main] startup cache warmup: quota fetch failed (non-fatal):', err);
      }
    })(),
    (async () => {
      // 模型列表预热：走与 renderer auth:getModels 同款的 platform/modellist 端点
      // （net.fetch + 原始 accessToken + departmentId），而不是 getServerApiBaseUrl() +
      // /api/models/available —— 后者的 baseUrl 会被 newapi_config 覆盖成
      // model-api-test.maas.com.cn，该域名的 /api/models/available 返回非 {code,data}
      // 信封（实测 code=undefined），updateServerModelMetadata 命中不了，cache 为空，
      // 启动同步只写 1 个 primaryModel 进 openclaw.json，网关按 1 模型加载，
      // run-preflight 闸门误判"缺模型"硬重启 ~47s。fetchServerModels 由 main 注入。
      try {
        const models = await fetchServerModels();
        if (!Array.isArray(models) || models.length === 0) {
          console.warn(`[Main] startup cache warmup: fetched ${Array.isArray(models) ? models.length : 'non-array'} server models; serverModelMetadataCache stays empty`);
          return;
        }
        updateServerModelMetadata(models);
        console.log(`[Main] startup cache warmup: loaded ${models.length} server models (platform/modellist)`);
      } catch (err) {
        console.warn('[Main] startup cache warmup: server models fetch failed (non-fatal):', err instanceof Error ? err.message : err);
      }
    })(),
  ]);

  return { subscriptionStatus, mediaGenerationEntitled };
}
