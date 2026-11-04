import { beforeEach, describe, expect, test, vi } from 'vitest';

const { updateServerModelMetadata } = vi.hoisted(() => ({
  updateServerModelMetadata: vi.fn(),
}));

vi.mock('./claudeSettings', () => ({
  updateServerModelMetadata,
}));

import {
  buildServerModelCapabilityHeaders,
  runStartupCacheWarmup,
} from './startupCacheWarmup';

beforeEach(() => {
  updateServerModelMetadata.mockReset();
});

describe('startup server model warmup', () => {
  test('sends the fixed K3 capability and client version', () => {
    expect(buildServerModelCapabilityHeaders('2026.7.23')).toEqual({
      Accept: 'application/json',
      'X-LobsterAI-Client-Capabilities': 'kimi-k3-agentic-v1,thinking-level-control-v1',
      'X-LobsterAI-Client-Version': '2026.7.23',
    });
  });

  test('passes the complete server model metadata into the main cache', async () => {
    // 2026-11-04：quota 预热腿已删除（/api/user/quota 后端无路由，旧 baseUrl 会被
    // newapi_config 劫持成 New-API 域名 401 刷屏）。本测试改为验证 warmup 不再
    // 发任何 fetchWithAuth 请求（模型抓取走注入的 fetchServerModels）。
    const serverModels = [{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsImage: true,
      supportsVideo: true,
      supportsThinking: true,
      supportsToolCalling: true,
      agenticReady: false,
      contextWindow: 1_048_576,
      maxTokens: 8_192,
    }];
    const fetchWithAuth = vi.fn();

    await runStartupCacheWarmup({
      fetchServerModels: async () => serverModels,
    });

    expect(updateServerModelMetadata).toHaveBeenCalledWith(serverModels);
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });
});
