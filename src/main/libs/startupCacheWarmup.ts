import {
  LOBSTERAI_CLIENT_CAPABILITIES,
  LOBSTERAI_CLIENT_CAPABILITIES_HEADER,
  LOBSTERAI_CLIENT_VERSION_HEADER,
} from '../../shared/providers/modelRuntimeProfiles';
import {
  type ServerModelMetadataInput,
  updateServerModelMetadata,
} from './claudeSettings';

export type ServerModelEntry = ServerModelMetadataInput;

export type StartupCacheWarmupDeps = {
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
 * Pre-warm model caches so provider resolution and config sync
 * see real server data instead of empty defaults.
 *
 * 2026-11-04：quota 预热腿已删除——/api/user/quota 在后端不存在，且旧实现走
 * getServerApiBaseUrl()（登录后被 newapi_config 劫持成 New-API 域名）必然 401
 * 刷屏。subscriptionStatus / mediaGenerationEntitled 两个状态门改由登录后的
 * auth:getQuota IPC（getAppBackendBaseUrl，路由存在与否由它自证）供数；
 * 启动窗口内沿用 cachedSubscriptionStatus 的既有默认值。
 */
export async function runStartupCacheWarmup(deps: StartupCacheWarmupDeps): Promise<StartupCacheWarmupResult> {
  const { fetchServerModels } = deps;

  await Promise.allSettled([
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

  return { subscriptionStatus: '', mediaGenerationEntitled: false };
}
