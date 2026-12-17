import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { NEXTWORK_IDENTITY_POLICY_PROMPT } from '../../shared/branding/identityPrompt';
import {
  BrowserCredentialLoginTool,
  BrowserCredentialMcpServer,
} from '../../shared/browserCredentials/constants';
import {
  BrowserWebSearchProvider,
  defaultBrowserWebAccessConfig,
} from '../../shared/browserWebAccess/constants';
import { MemoryWrite } from '../../shared/memory/constants';
import { ProviderName } from '../../shared/providers';
import { DEFAULT_QQ_CONFIG } from '../im/types';
import { OpenClawAgentOwnership } from './openclawAgentModels';
import { stripProactiveHeartbeatSection } from './openclawHeartbeatRepair';
import { OpenClawQQPlugin, QQ_APPROVALS_DISABLED } from './openclawQQConfig';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd(),
    getPath: (name: string) => {
      if (name === 'home') return os.homedir();
      return os.tmpdir();
    },
  },
}));

const mockRuntimeState = vi.hoisted(() => ({
  proxyPort: null as number | null,
  bundledThirdPartyExtensionsDir: null as string | null,
  runtimeBundledExtensionIds: new Set(['xai']),
  modelCompatPluginAvailable: true,
  serverModels: [] as Array<{
    modelId: string;
    modelName?: string;
    provider?: string;
    apiFormat?: string;
    runtimeProfile?: string;
    supportsImage?: boolean;
    supportsVideo?: boolean;
    supportsThinking?: boolean;
    supportsToolCalling?: boolean;
    agenticReady?: boolean;
    contextWindow?: number;
    maxTokens?: number;
    explicitContextCache?: boolean;
  }>,
  enabledProviders: [] as Array<{
    providerName: string;
    baseURL: string;
    apiKey: string;
    apiType: 'anthropic' | 'openai';
    authType?: 'apikey' | 'oauth';
    codingPlanEnabled: boolean;
    models: Array<{
      id: string;
      name: string;
      supportsImage?: boolean;
      supportsVideo?: boolean;
      supportsThinking?: boolean;
      contextWindow?: number;
      maxTokens?: number;
      customParams?: Record<string, unknown>;
    }>;
  }>,
  providerSourceEntries: [] as Array<{
    providerName: string;
    codingPlanEnabled: boolean;
    authType?: 'apikey' | 'oauth';
    displayName?: string;
  }>,
  rawApiConfig: {
    config: {
      baseURL: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-test',
      apiType: 'openai',
    },
    providerMetadata: {
      providerName: 'openai',
      codingPlanEnabled: false,
      supportsImage: false,
      modelName: 'GPT Test',
    },
  } as {
    config: {
      baseURL: string;
      apiKey: string;
      model: string;
      apiType: 'anthropic' | 'openai';
    };
    providerMetadata: {
      providerName: string;
      authType?: 'apikey' | 'oauth';
      codingPlanEnabled: boolean;
      runtimeProfile?: string;
      supportsImage?: boolean;
      supportsVideo?: boolean;
      supportsThinking?: boolean;
      modelName?: string;
      contextWindow?: number;
      maxTokens?: number;
    };
  },
}));

vi.mock('./claudeSettings', () => ({
  getAllServerModelMetadata: () => mockRuntimeState.serverModels,
  listProviderSourceEntries: () => mockRuntimeState.providerSourceEntries,
  resolveAllEnabledProviderConfigs: () => mockRuntimeState.enabledProviders,
  resolveAllProviderApiKeys: () => ({}),
  resolveRawApiConfig: () => mockRuntimeState.rawApiConfig,
  // mediaSkillVisibility.ts imports this at module scope; without it every
  // sync() in this file throws instead of exercising the config output.
  resolveArkApiKeyFromAppProviders: () => undefined,
}));

vi.mock('./openclawLocalExtensions', () => ({
  findBundledExtensionsDir: () => null,
  findBundledThirdPartyExtensionsDir: () => mockRuntimeState.bundledThirdPartyExtensionsDir,
  findThirdPartyExtensionsDir: () => null,
  hasBundledOpenClawExtension: (id: string) => (
    id !== 'qwen-portal-auth'
    && (id !== 'lobsterai-model-compat' || mockRuntimeState.modelCompatPluginAvailable)
  ),
  hasRuntimeBundledOpenClawExtension: (id: string) => mockRuntimeState.runtimeBundledExtensionIds.has(id),
  hasRuntimeOpenClawExtension: (id: string) => (
    id !== 'qwen-portal-auth'
    && (id !== 'lobsterai-model-compat' || mockRuntimeState.modelCompatPluginAvailable)
  ),
  resolveOpenClawExtensionPluginId: (id: string) => {
    const manifestIds: Record<string, string> = {
      qqbot: 'openclaw-qqbot',
      'clawemail-email': 'email',
      'openclaw-nim-channel': 'nimsuite-openclaw-nim-channel',
    };
    if (id === 'qwen-portal-auth') return null;
    return manifestIds[id] ?? id;
  },
}));

vi.mock('./openclawTokenProxy', () => ({
  getOpenClawTokenProxyPort: () => mockRuntimeState.proxyPort,
}));

const readBundledWorkspaceTemplate = (filename: 'AGENTS.md' | 'SOUL.md' | 'USER.md'): string => {
  const content = fs.readFileSync(
    path.join(process.cwd(), 'vendor', 'openclaw-runtime', 'current', 'docs', 'reference', 'templates', filename),
    'utf8',
  );
  const endIndex = content.indexOf('\n---', 3);
  return (endIndex < 0 ? content : content.slice(endIndex + 4)).trim();
};

describe('OpenClawConfigSync runtime config output', () => {
  let tmpDir: string;
  let configPath: string;
  let stateDir: string;

  beforeEach(() => {
    // 窗口上限显式关掉：这里测的是**线上最终语义**（窗口按声明值原样透传）。
    // 源码里那个 OPENCLAW_DEBUG_CONTEXT_WINDOW_CEILING 是测「这次对话已经装不下了」
    // 压缩卡片用的临时值，将来改回 undefined 时下面的断言一行都不用动。
    vi.stubEnv('NEXTWORK_DEBUG_CONTEXT_WINDOW_CEILING', '0');
    mockRuntimeState.proxyPort = null;
    mockRuntimeState.bundledThirdPartyExtensionsDir = null;
    mockRuntimeState.runtimeBundledExtensionIds = new Set(['xai']);
    mockRuntimeState.modelCompatPluginAvailable = true;
    mockRuntimeState.serverModels = [];
    mockRuntimeState.enabledProviders = [];
    mockRuntimeState.providerSourceEntries = [];
    mockRuntimeState.rawApiConfig = {
      config: {
        baseURL: 'https://api.openai.com/v1',
        apiKey: 'sk-test',
        model: 'gpt-test',
        apiType: 'openai',
      },
      providerMetadata: {
        providerName: 'openai',
        codingPlanEnabled: false,
        supportsImage: false,
        modelName: 'GPT Test',
      },
    };
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-config-sync-'));
    stateDir = path.join(tmpDir, 'state');
    configPath = path.join(stateDir, 'openclaw.json');
    fs.mkdirSync(stateDir, { recursive: true });
  });

  afterEach(async () => {
    if (!path.resolve(tmpDir).startsWith(path.resolve(os.tmpdir()) + path.sep)) {
      throw new Error('Refusing to clean up outside the temporary fixture directory');
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    const { restoreOriginalProxyEnv, setSystemProxyEnabled } = await import('./systemProxy');
    setSystemProxyEnabled(false);
    restoreOriginalProxyEnv();
  });

  describe('managed model policy', () => {
    beforeEach(() => {
      mockRuntimeState.enabledProviders = [{
        providerName: ProviderName.OpenAI,
        baseURL: 'https://api.openai.com/v1',
        apiKey: 'fixture-key',
        apiType: 'openai',
        codingPlanEnabled: false,
        models: [
          { id: 'gpt-test', name: 'GPT Test', customParams: { temperature: 0.4 } },
          { id: 'gpt-second', name: 'GPT Second' },
        ],
      }];
    });

    // Match the policy and marker materialized by OpenClaw v2026.8.1 config writes.
    const writeGatewayModelPolicy = (policy?: Record<string, unknown>) => {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      config.agents.defaults.modelPolicy = policy ?? { allow: Object.keys(config.agents.defaults.models) };
      config.meta = { lastTouchedVersion: '2026.8.1', migrations: { modelPolicyAllowlist: true } };
      fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
      return config;
    };

    test('stays unchanged after gateway policy normalization on repeated syncs', async () => {
      const sync = await createSync();
      expect(sync.sync('initial-model-policy')).toMatchObject({ ok: true, changed: true });
      for (let iteration = 0; iteration < 2; iteration += 1) {
        writeGatewayModelPolicy();
        const before = fs.readFileSync(configPath, 'utf8');
        const resync = iteration === 0 ? sync : await createSync();
        expect(resync.sync('skills-changed')).toMatchObject({ ok: true, changed: false });
        expect(fs.readFileSync(configPath, 'utf8')).toBe(before);
      }
    });

    test('updates a migrated managed allowlist when models and the default model change', async () => {
      const sync = await createSync();
      sync.sync('initial-model-policy');
      writeGatewayModelPolicy();
      const provider = mockRuntimeState.enabledProviders[0];
      provider.models.push({ id: 'gpt-next', name: 'GPT Next', customParams: { temperature: 0.5 } });

      expect(sync.sync('model-added')).toMatchObject({ ok: true, changed: true });
      const added = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(added.agents.defaults.modelPolicy).toEqual({
        allow: ['openai/gpt-test', 'openai/gpt-second', 'openai/gpt-next'],
      });
      expect(sync.sync('unchanged-models')).toMatchObject({ ok: true, changed: false });

      provider.models = provider.models.filter(model => model.id !== 'gpt-test');
      mockRuntimeState.rawApiConfig.config!.model = 'gpt-next';
      expect(sync.sync('default-model-replaced')).toMatchObject({ ok: true, changed: true });
      const removed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(removed.agents.defaults.model.primary).toBe('openai/gpt-next');
      expect(removed.agents.defaults.modelPolicy).toEqual({ allow: ['openai/gpt-second', 'openai/gpt-next'] });
      expect(removed.meta.migrations.modelPolicyAllowlist).toBe(true);
      expect(sync.sync('unchanged-models')).toMatchObject({ ok: true, changed: false });
    });

    test('does not rewrite model metadata reordered by a gateway config write', async () => {
      const sync = await createSync();
      sync.sync('initial-model-policy');
      const config = writeGatewayModelPolicy();
      config.agents.defaults.models = Object.fromEntries(
        Object.entries(config.agents.defaults.models).reverse(),
      );
      fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
      const before = fs.readFileSync(configPath, 'utf8');

      expect(sync.sync('skills-changed')).toMatchObject({ ok: true, changed: false });
      expect(fs.readFileSync(configPath, 'utf8')).toBe(before);
    });

    test('keeps a spaced legacy model ID readable and converges after repairing an already generated policy', async () => {
      const provider = mockRuntimeState.enabledProviders[0];
      provider.models.push({ id: 'DeepSeek V4 Pro', name: 'DeepSeek V4 Pro' });
      const sync = await createSync();
      expect(sync.sync('legacy-model-upgrade')).toMatchObject({ ok: true, changed: true });
      const legacy = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(legacy.agents.defaults.models['openai/DeepSeek V4 Pro']).toEqual({});
      expect(legacy.agents.defaults.modelPolicy).toBeUndefined();
      expect(legacy.meta?.migrations?.modelPolicyAllowlist).toBeUndefined();
      expect(sync.sync('skills-changed')).toMatchObject({ ok: true, changed: false });

      // Reproduce the invalid full allowlist emitted by PR #2742.
      writeGatewayModelPolicy();
      const restarted = await createSync();
      expect(restarted.sync('recover-invalid-policy')).toMatchObject({ ok: true, changed: true });
      const repaired = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(repaired.agents.defaults.models).toEqual(legacy.agents.defaults.models);
      expect(repaired.agents.defaults.modelPolicy).toBeUndefined();
      expect(repaired.meta?.migrations?.modelPolicyAllowlist).toBeUndefined();
      expect(restarted.sync('skills-changed')).toMatchObject({ ok: true, changed: false });

      provider.models.at(-1)!.id = 'deepseek-v4-pro';
      expect(restarted.sync('model-id-corrected')).toMatchObject({ ok: true, changed: true });
      const corrected = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(corrected.agents.defaults.modelPolicy.allow).toContain('openai/deepseek-v4-pro');
      expect(corrected.meta.migrations.modelPolicyAllowlist).toBe(true);
      expect(restarted.sync('skills-changed')).toMatchObject({ ok: true, changed: false });
    });

    test('repairs an invalid generated policy even before provider credentials become available', async () => {
      mockRuntimeState.enabledProviders[0].models.push({ id: 'DeepSeek V4 Pro', name: 'DeepSeek V4 Pro' });
      const sync = await createSync();
      sync.sync('initial-model-policy');
      const corrupted = writeGatewayModelPolicy();
      const apiConfig = mockRuntimeState.rawApiConfig.config;
      mockRuntimeState.rawApiConfig.config = null;

      expect(sync.sync('credentials-unavailable')).toMatchObject({ ok: true, changed: true });
      const repaired = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(repaired.models).toBeUndefined();
      expect(repaired.agents.defaults.models).toEqual(corrupted.agents.defaults.models);
      expect(repaired.agents.defaults.modelPolicy).toBeUndefined();
      expect(repaired.meta?.migrations?.modelPolicyAllowlist).toBeUndefined();
      expect(sync.sync('still-unavailable')).toMatchObject({ ok: true, changed: false });

      mockRuntimeState.rawApiConfig.config = apiConfig;
      expect(sync.sync('credentials-restored')).toMatchObject({ ok: true, changed: true });
      expect(sync.sync('skills-changed')).toMatchObject({ ok: true, changed: false });
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).agents.defaults.modelPolicy).toBeUndefined();
    });

    test('still delivers changes to array values in model parameters', async () => {
      const model = mockRuntimeState.enabledProviders[0].models[0];
      model.customParams = { stop: ['first', 'second'] };
      const sync = await createSync();
      sync.sync('initial-model-policy');
      model.customParams = { stop: ['second', 'first'] };

      expect(sync.sync('array-order-changed')).toMatchObject({ ok: true, changed: true });
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config.agents.defaults.models['openai/gpt-test'].params.extra_body.stop).toEqual(['second', 'first']);
      expect(sync.sync('unchanged-models')).toMatchObject({ ok: true, changed: false });
    });

    test.each([
      { allow: ['openai/gpt-test'] },
      { allow: [] },
      { allow: ['openai/*'] },
      {},
    ])('preserves an authored policy %j when the managed model catalog changes', async (policy) => {
      const sync = await createSync();
      sync.sync('initial-model-policy');
      writeGatewayModelPolicy(policy);
      mockRuntimeState.enabledProviders[0].models.push({ id: 'gpt-next', name: 'GPT Next' });

      expect(sync.sync('model-added')).toMatchObject({ ok: true, changed: true });
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config.agents.defaults.modelPolicy).toEqual(policy);
      expect(sync.sync('unchanged-models')).toMatchObject({ ok: true, changed: false });
    });

    // [2026-12-01 改口径] 旧行为「白名单不存在 → 永远保持不受限」已废：引擎对
    // 「无 modelPolicy」的语义是全部放行，服务端下架的模型照样能跑（现场
    // a797b70c：定时任务在「模型已不可用」红字下跑成「成功」）。现在这个状态
    // 会重建白名单，内容 = models 表全部键；重建后是标准托管态，再同步不写盘。
    test('rebuilds the managed allowlist for a migrated metadata-only model map', async () => {
      const sync = await createSync();
      sync.sync('initial-model-policy');
      const config = writeGatewayModelPolicy();
      delete config.agents.defaults.modelPolicy;
      fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

      expect(sync.sync('skills-changed')).toMatchObject({ ok: true, changed: true });
      const rebuilt = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(rebuilt.agents.defaults.modelPolicy).toEqual({
        allow: Object.keys(rebuilt.agents.defaults.models),
      });
      expect(rebuilt.meta.migrations).toEqual({ modelPolicyAllowlist: true });
      expect(sync.sync('unchanged-models')).toMatchObject({ ok: true, changed: false });
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual(rebuilt);
    });

    test('preserves policy and migration metadata during logout and model recovery', async () => {
      const sync = await createSync();
      sync.sync('initial-model-policy');
      const configured = writeGatewayModelPolicy();
      const apiConfig = mockRuntimeState.rawApiConfig.config;
      mockRuntimeState.rawApiConfig.config = null;

      expect(sync.sync('logout')).toMatchObject({ ok: true, changed: true });
      const minimal = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(minimal.models).toBeUndefined();
      expect(minimal.agents.defaults.modelPolicy).toEqual(configured.agents.defaults.modelPolicy);
      expect(minimal.meta.migrations).toEqual({ modelPolicyAllowlist: true });
      expect(sync.sync('still-logged-out')).toMatchObject({ ok: true, changed: false });

      mockRuntimeState.rawApiConfig.config = apiConfig;
      expect(sync.sync('model-recovered')).toMatchObject({ ok: true, changed: true });
      const recovered = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(recovered.agents.defaults.modelPolicy).toEqual(configured.agents.defaults.modelPolicy);
      expect(recovered.meta.migrations).toEqual({ modelPolicyAllowlist: true });
      expect(sync.sync('unchanged-models')).toMatchObject({ ok: true, changed: false });
    });

    test('preserves the channels section across a logout (model-less) sync', async () => {
      const sync = await createSync();
      sync.sync('initial-model-policy');
      // Simulate a previously IM-synced channels section on disk (written by an
      // earlier im-config-change full sync while a model was configured).
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const channels = {
        'dingtalk-connector': {
          accounts: {
            bfefa552: {
              enabled: true,
              name: '波西',
              clientId: 'ding2imzl6phzfswqfvl',
              clientSecret: '${LOBSTER_DINGTALK_CLIENT_SECRET}',
              dmPolicy: 'open',
            },
          },
        },
      };
      config.channels = channels;
      fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
      const apiConfig = mockRuntimeState.rawApiConfig.config;
      mockRuntimeState.rawApiConfig.config = null;

      // 2026-11-09 incident: the minimal (logout) sync dropped `channels`, the
      // post-logout gateway restart left the dingtalk account unconfigured, and
      // every cron delivery failed with "Invalid DingtalkConfig: clientId is
      // required" until a full re-sync + restart happened to line up.
      expect(sync.sync('logout')).toMatchObject({ ok: true, changed: true });
      const minimal = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(minimal.channels).toEqual(channels);

      mockRuntimeState.rawApiConfig.config = apiConfig;
      expect(sync.sync('model-recovered')).toMatchObject({ ok: true, changed: true });
    });

    test('repairs a missing migration marker but ignores write-version metadata', async () => {
      const sync = await createSync();
      sync.sync('initial-model-policy');
      const config = writeGatewayModelPolicy();
      delete config.meta.migrations;
      fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

      expect(sync.sync('missing-migration-marker')).toMatchObject({ ok: true, changed: true });
      const repaired = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(repaired.agents.defaults.modelPolicy).toEqual(config.agents.defaults.modelPolicy);
      expect(repaired.meta.migrations).toEqual({ modelPolicyAllowlist: true });
      repaired.meta.lastTouchedVersion = '2026.8.1';
      fs.writeFileSync(configPath, `${JSON.stringify(repaired, null, 2)}\n`);
      const before = fs.readFileSync(configPath, 'utf8');
      expect(sync.sync('only-write-version-changed')).toMatchObject({ ok: true, changed: false });
      expect(fs.readFileSync(configPath, 'utf8')).toBe(before);
    });

    test('does not restrict models when no legacy model defaults are generated', async () => {
      mockRuntimeState.enabledProviders[0].models[0].customParams = undefined;
      const sync = await createSync();
      sync.sync('no-model-defaults');
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config.agents.defaults.models).toBeUndefined();
      expect(config.agents.defaults.modelPolicy).toBeUndefined();
      expect(config.meta.migrations).toEqual({ modelPolicyAllowlist: true });
      expect(sync.sync('unchanged-models')).toMatchObject({ ok: true, changed: false });
    });

    test('removes an automatic allowlist when its legacy model map is no longer generated', async () => {
      const sync = await createSync();
      sync.sync('initial-model-policy');
      writeGatewayModelPolicy();
      mockRuntimeState.enabledProviders[0].models[0].customParams = undefined;

      expect(sync.sync('custom-params-removed')).toMatchObject({ ok: true, changed: true });
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config.agents.defaults.models).toBeUndefined();
      expect(config.agents.defaults.modelPolicy).toBeUndefined();
      expect(config.meta.migrations).toEqual({ modelPolicyAllowlist: true });
      expect(sync.sync('unchanged-models')).toMatchObject({ ok: true, changed: false });
    });
  });

  const defaultCoworkConfig = (overrides: Record<string, unknown> = {}) => ({
    workingDirectory: tmpDir,
    systemPrompt: '',
    executionMode: 'local',
    agentEngine: 'openclaw',
    memoryEnabled: false,
    memoryImplicitUpdateEnabled: false,
    memoryLlmJudgeEnabled: false,
    memoryGuardLevel: 'balanced',
    memoryUserMemoriesMaxItems: 100,
    skipMissedJobs: false,
    ...overrides,
  });

  // The default engineManager mock exposes no version, so
  // usesOpenClaw831ConfigSchema() treats every sync in this file as a pre-2026.8
  // runtime. Cases that must exercise the 2026.8.x schema branch use this mock
  // instead: same shape plus the pinned engine version and a runtime root.
  const makeV81EngineManagerMock = (runtimeRoot: string) => ({
    getConfigPath: () => configPath,
    getGatewayToken: () => 'gateway-token',
    getStateDir: () => stateDir,
    getBaseDir: () => tmpDir,
    getRuntimeRoot: () => runtimeRoot,
    getStatus: () => ({ version: 'v2026.8.1' }),
    getDesiredVersion: () => 'v2026.8.1',
  });

  const createSync = async (overrides: Record<string, unknown> = {}) => {
    const { OpenClawConfigSync } = await import('./openclawConfigSync');

    return new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => defaultCoworkConfig(),
      isEnterprise: () => false,
      getTelegramInstances: () => [],
      getDiscordOpenClawConfig: () => null,
      getDingTalkInstances: () => [],
      getFeishuInstances: () => [],
      getQQInstances: () => [],
      getWecomConfig: () => null,
      getWecomInstances: () => [],
      getPopoInstances: () => [],
      getNimConfig: () => null,
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => null,
      getIMSettings: () => null,
      getSkillsList: () => [],
      getAgents: () => [],
      ...overrides,
    } as never);
  };

  // Channel-admitted senders are never owners (`commands.ownerAllowFrom` drops
  // wildcards), so scheduling in IM conversations depends on the scoped
  // `cron.allowChannelScheduling` opt-in rather than on a wildcard entry.
  test('enables channel scheduling without promoting IM senders to global owners', async () => {
    fs.writeFileSync(configPath, JSON.stringify({
      commands: { ownerAllowFrom: ['gateway-client', '*'] },
      cron: { enabled: true },
    }));
    const sync = await createSync();
    expect(sync.sync('upgrade-channel-scheduling')).toMatchObject({ ok: true, changed: true });
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.commands.ownerAllowFrom).toEqual(['gateway-client']);
    expect(config.cron).toMatchObject({ enabled: true, allowChannelScheduling: true });
    expect(sync.sync('repeat-channel-scheduling')).toMatchObject({ ok: true, changed: false });
  });

  test('emits stable explicit ownership after an upgrade and preserves channel routing', async () => {
    fs.writeFileSync(configPath, JSON.stringify({ agents: {
      ownership: OpenClawAgentOwnership.Explicit,
      list: [{ id: 'main', default: true }, { id: 'worker' }],
    } }));
    const sync = await createSync({
      getAgents: () => ['main', 'worker', 'disabled'].map(id => ({
        id, name: id, enabled: id !== 'disabled', isDefault: id === 'main',
        model: '', workingDirectory: '', description: '', systemPrompt: '', identity: '',
        icon: '', skillIds: [], source: 'custom', presetId: '', createdAt: 0, updatedAt: 0,
      })),
      getQQInstances: () => ['account1-long', 'account2-long'].map(instanceId => ({
        ...DEFAULT_QQ_CONFIG, enabled: true, appId: instanceId, instanceId, instanceName: instanceId,
      })),
      getIMSettings: () => ({ platformAgentBindings: { qq: 'worker', 'qq:account1-long': 'main' } }),
    });
    expect(sync.sync('upgrade-roster').ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.agents.ownership).toBe(OpenClawAgentOwnership.Explicit);
    expect(config.agents).not.toHaveProperty('list');
    expect(Object.keys(config.agents.entries)).toEqual(['main', 'worker']);
    expect(config.agents.entries.main).not.toHaveProperty('default');
    expect(config.agents.entries.main).not.toHaveProperty('id');
    expect(config.agents.entries.main.workspace).toBe(path.join(stateDir, 'workspace-main'));
    expect(config.agents.entries.worker.workspace).toBe(path.join(stateDir, 'workspace-worker'));
    expect(config.agents.defaults).toMatchObject({
      systemAgent: { agentId: 'main' }, authInheritance: { agentId: 'main' },
      sessionStore: { agentId: 'main' }, heartbeat: { agentId: 'main' },
    });
    expect(config.talk.agentId).toBe('main');
    expect(config.bindings).toEqual([
      { agentId: 'main', match: { channel: OpenClawQQPlugin.Channel, accountId: 'account1' } },
      { agentId: 'worker', match: { channel: OpenClawQQPlugin.Channel, accountId: '*' } },
      { agentId: 'main', match: { channel: 'openclaw-weixin', accountId: '*' } },
    ]);
    expect(config.channels.qqbot.allowFrom).toEqual([QQ_APPROVALS_DISABLED]);
    expect(config.channels.qqbot.accounts.account1).toMatchObject({
      dmPolicy: 'open', allowFrom: [QQ_APPROVALS_DISABLED], clientSecret: '${LOBSTER_QQ_CLIENT_SECRET}',
    });
    expect(config.channels.qqbot.accounts.account2.clientSecret).toBe('${LOBSTER_QQ_CLIENT_SECRET_1}');
    expect(sync.sync('repeat-roster')).toMatchObject({ ok: true, changed: false });
  });

  test('routes unbound channels to main without platform binding settings', async () => {
    const sync = await createSync({
      getQQInstances: () => [{ ...DEFAULT_QQ_CONFIG, enabled: true, appId: '123', instanceId: 'account1', instanceName: 'QA' }],
    });
    expect(sync.sync('unbound-channel').ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.bindings).toContainEqual({ agentId: 'main', match: { channel: OpenClawQQPlugin.Channel, accountId: '*' } });
  });

  test('keys OpenClaw skill entries by frontmatter name, not directory id', async () => {
    const sync = await createSync({
      // Mirrors bundled skills whose SKILL.md frontmatter name differs from
      // the directory-derived id (see issue #2441): OpenClaw resolves
      // skills.entries overrides by frontmatter name only.
      getSkillsList: () => [
        { id: 'technology-search', skillKey: 'technology-search', name: 'technology-search', enabled: false },
        { id: 'remotion-best-practices', skillKey: 'remotion-best-practices', name: 'remotion-best-practices', enabled: false },
        { id: 'weather', skillKey: 'weather', name: 'weather', enabled: true },
      ],
    });

    const result = sync.sync('skill-entry-keys');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.skills.entries).toMatchObject({
      'technology-search': { enabled: false },
      'remotion-best-practices': { enabled: false },
      weather: { enabled: true },
    });
    expect(config.skills.entries).not.toHaveProperty('technology-news-search');
    expect(config.skills.entries).not.toHaveProperty('remotion');
  });

  test('writes OpenClaw config fields required by LobsterAI patches', async () => {
    const legacyWorkingDirectory = path.join(tmpDir, 'legacy-working-directory');
    const mainAgentWorkingDirectory = path.join(tmpDir, 'main-agent-working-directory');

    const sync = await createSync({
      getCoworkConfig: () => ({
        workingDirectory: legacyWorkingDirectory,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: true,
      }),
      getAgents: () => [
        {
          id: 'main',
          name: 'Main',
          description: '',
          systemPrompt: '',
          identity: '',
          model: '',
          workingDirectory: mainAgentWorkingDirectory,
          icon: '',
          skillIds: [],
          enabled: true,
          isDefault: true,
          source: 'custom',
          presetId: '',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });

    const result = sync.sync('lobsterai-patch-dependent-fields');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const mainEntry = config.agents.entries.main;

    expect(config.cron.skipMissedJobs).toBe(true);
    expect(config.cron.store).toBeUndefined();
    expect(config.cron.maxConcurrentRuns).toBeUndefined();
    expect(config.agents.defaults.modelSelectionScope).toBe('session');
    expect(config.agents.defaults.cwd).toBe(path.resolve(mainAgentWorkingDirectory));
    expect(mainEntry.cwd).toBe(path.resolve(mainAgentWorkingDirectory));
  });

  // 2026-12-08: OpenClaw loads at most 200 skills per source by default and drops the rest
  // in name order. A machine with 283 skills (141 `distilled-*` sorting first) lost 83
  // regular skills, so routed skills never reached the run snapshot and usage went
  // unrecorded. Both discovery limits are raised together; the model-facing prompt cap
  // stays on the engine default on purpose.
  test('raises OpenClaw skill discovery limits above the engine defaults', async () => {
    const sync = await createSync();
    expect(sync.sync('skill-discovery-limits').ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.skills.limits).toEqual({ maxCandidatesPerRoot: 35000, maxSkillsLoadedPerSource: 30000 });
  });

  test('keeps the raised skill discovery limits in the minimal config', async () => {
    const sync = await createSync();
    sync.sync('initial-skill-discovery-limits');
    mockRuntimeState.rawApiConfig.config = null;

    expect(sync.sync('logout')).toMatchObject({ ok: true, changed: true });
    const minimal = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(minimal.skills.limits).toEqual({ maxCandidatesPerRoot: 35000, maxSkillsLoadedPerSource: 30000 });
  });

  // 2026-11-09 fengyan 机（dev 包 + 未含 runRetentionDays 补丁的旧 schema runtime）：
  // config sync 无条件写 cron.runRetentionDays ⇒ 引擎 config 校验 exit 78
  // 「Unrecognized key: runRetentionDays」⇒ 界面「引擎配置无效，网关启动已停止」，
  // 一键修复无效（重建的 openclaw.json 下次 sync 又把键写回去）。回归锁：键只下发给
  // gateway-bundle.mjs 里真的带这个 schema 字面量的 runtime；探测不到一律不发（fail
  // closed——宁可回退引擎默认 7 天保留，也不能把网关打死）。
  test('gates cron.runRetentionDays on the runtime bundle capability', async () => {
    const makeEngineManagerMock = (runtimeRoot: string) => ({
      getConfigPath: () => configPath,
      getGatewayToken: () => 'gateway-token',
      getStateDir: () => stateDir,
      getBaseDir: () => tmpDir,
      getRuntimeRoot: () => runtimeRoot,
    });

    // 旧 runtime：bundle 里没有该字面量（zod schema 不认这个键）→ 不发键。
    const oldRoot = fs.mkdtempSync(path.join(tmpDir, 'engine-root-old-'));
    fs.writeFileSync(path.join(oldRoot, 'gateway-bundle.mjs'), '// fake old-runtime bundle\n');
    const oldSync = await createSync({ engineManager: makeEngineManagerMock(oldRoot) as never });
    expect(oldSync.sync('old-runtime-retention-gate')).toMatchObject({ ok: true });
    const oldConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(oldConfig.cron.runRetentionDays).toBeUndefined();
    expect(oldConfig.cron.sessionRetention).toBe('7d');

    // 新 runtime：bundle 含 zod schema 的键字面量 → 发 90 天（2026-10-16 事故口径）。
    const newRoot = fs.mkdtempSync(path.join(tmpDir, 'engine-root-new-'));
    fs.writeFileSync(
      path.join(newRoot, 'gateway-bundle.mjs'),
      '// fake patched runtime bundle\nrunRetentionDays: z.number().min(0).optional()\n',
    );
    const newSync = await createSync({ engineManager: makeEngineManagerMock(newRoot) as never });
    expect(newSync.sync('new-runtime-retention-gate')).toMatchObject({ ok: true, changed: true });
    const newConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(newConfig.cron.runRetentionDays).toBe(90);
  });

  // 2026-12-09 Mac 测试机 1.2.5：「每日工作记录提醒」（工作日 17:30）装完新包
  // 14:10 就执行了一次。根因：config sync 在 2026.8.x 引擎上无条件丢弃
  // cron.skipMissedJobs（注释称「8.1 拒绝 6.1 时代的键」），但 8.1 补丁
  // openclaw-cron-skip-missed-jobs.patch 早已让引擎的 zod schema 接受该键并实现
  // 跳过。于是默认开启的「跳过未执行任务」形同虚设，引擎一直按默认补跑停机期间
  // 错过的周期任务。回归锁：2026.8.x 引擎按 bundle 能力探测决定是否下发，而不是
  // 按版本号一刀切丢弃。
  test('sends cron.skipMissedJobs to a 2026.8.x runtime whose bundle accepts the key', async () => {
    const runtimeRoot = fs.mkdtempSync(path.join(tmpDir, 'engine-root-skip-missed-'));
    fs.writeFileSync(
      path.join(runtimeRoot, 'gateway-bundle.mjs'),
      '// fake patched runtime bundle\nskipMissedJobs: Io().optional(),\n',
    );

    const sync = await createSync({
      engineManager: makeV81EngineManagerMock(runtimeRoot),
      getCoworkConfig: () => defaultCoworkConfig({ skipMissedJobs: true }),
    });

    expect(sync.sync('skip-missed-jobs-supported-runtime').ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.cron.skipMissedJobs).toBe(true);
  });

  test('omits cron.skipMissedJobs from a 2026.8.x runtime whose bundle rejects the key', async () => {
    // 2026.8.x 的 bundle 但没打该补丁：zod schema 不认这个键，写进去会让
    // 引擎 config 校验失败、网关起不来（exit 78）。探测不到一律不发。
    const runtimeRoot = fs.mkdtempSync(path.join(tmpDir, 'engine-root-skip-missed-unpatched-'));
    fs.writeFileSync(path.join(runtimeRoot, 'gateway-bundle.mjs'), '// fake unpatched bundle\n');

    const sync = await createSync({
      engineManager: makeV81EngineManagerMock(runtimeRoot),
      getCoworkConfig: () => defaultCoworkConfig({ skipMissedJobs: true }),
    });

    expect(sync.sync('skip-missed-jobs-unsupported-runtime').ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.cron).not.toHaveProperty('skipMissedJobs');
  });

  test('forwards a disabled skipMissedJobs to a 2026.8.x runtime instead of dropping it', async () => {
    // 用户主动关掉开关 = 明确要「补跑」。只发 true 不发 false 会让关不掉。
    const runtimeRoot = fs.mkdtempSync(path.join(tmpDir, 'engine-root-skip-missed-off-'));
    fs.writeFileSync(
      path.join(runtimeRoot, 'gateway-bundle.mjs'),
      '// fake patched runtime bundle\nskipMissedJobs: Io().optional(),\n',
    );

    const sync = await createSync({
      engineManager: makeV81EngineManagerMock(runtimeRoot),
      getCoworkConfig: () => defaultCoworkConfig({ skipMissedJobs: false }),
    });

    expect(sync.sync('skip-missed-jobs-disabled').ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.cron.skipMissedJobs).toBe(false);
  });

  test('omits retired OpenClaw model pricing config', async () => {
    const sync = await createSync();

    const result = sync.sync('disable-model-pricing');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.pricing).toBeUndefined();
    expect(config.meta.lastTouchedAt).toBeUndefined();
  });

  test.runIf(fs.existsSync(path.resolve('vendor/openclaw-runtime/current/openclaw.mjs')))(
    'passes validation from the pinned OpenClaw runtime',
    async () => {
      mockRuntimeState.bundledThirdPartyExtensionsDir = path.resolve(
        'vendor/openclaw-runtime/current/third-party-extensions',
      );
      const sync = await createSync({
        getWebSearchCallbackUrl: () => 'http://127.0.0.1:3210/web-search',
      });
      const result = sync.sync('pinned-runtime-schema-validation');
      expect(result.ok).toBe(true);

      const runtimeRoot = path.resolve('vendor/openclaw-runtime/current');
      const validation = spawnSync(
        process.execPath,
        [path.join(runtimeRoot, 'openclaw.mjs'), 'config', 'validate'],
        {
          cwd: runtimeRoot,
          env: {
            ...process.env,
            OPENCLAW_CONFIG_PATH: configPath,
            OPENCLAW_STATE_DIR: stateDir,
            OPENCLAW_HOME: tmpDir,
            OPENCLAW_GATEWAY_TOKEN: 'gateway-token',
          },
          encoding: 'utf8',
          timeout: 60_000,
        },
      );

      const validationOutput = `${validation.stdout ?? ''}\n${validation.stderr ?? ''}`;
      expect(validation.error, validationOutput).toBeUndefined();
      expect(validation.status, validationOutput).toBe(0);
    },
    90_000,
  );

  test('strips plugin-index-managed plugins.installs while preserving other plugins keys', async () => {
    // A leaked plugins.installs on disk poisons config.set hot delivery
    // (the gateway rejects the key) and makes the gateway self-restart on
    // the file diff — sync must scrub it on every write.
    fs.writeFileSync(configPath, `${JSON.stringify({
      gateway: { mode: 'local', port: 18789 },
      plugins: {
        entries: { 'runtime-injected-plugin': { enabled: true } },
        allow: ['runtime-injected-plugin'],
        slots: { memory: 'memory-core' },
        installs: { xai: { source: 'npm', version: '1.0.0' } },
      },
    }, null, 2)}\n`, 'utf8');
    const sync = await createSync();

    const result = sync.sync('installs-scrub');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.installs).toBeUndefined();
    expect(config.plugins.entries['runtime-injected-plugin']).toEqual({ enabled: true });
    expect(config.plugins.allow).toContain('runtime-injected-plugin');
    expect(config.plugins.slots.memory).toBe('none');
    expect(config.gateway.port).toBe(18789);
  });

  test('defaults memory search to local FTS-only when embeddings are disabled', async () => {
    const sync = await createSync({
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: true,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
        embeddingEnabled: false,
        embeddingProvider: 'openai',
        embeddingModel: '',
        embeddingLocalModelPath: '',
        embeddingVectorWeight: 0.7,
        embeddingRemoteBaseUrl: '',
        embeddingRemoteApiKey: '',
      }),
    });

    const result = sync.sync('memory-search-default-fts');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.memory.search).toMatchObject({
      enabled: true,
      provider: 'none',
      fallback: 'none',
      store: {
        fts: { tokenizer: 'trigram' },
        vector: { enabled: false },
      },
    });
    expect(config.memory.search.remote).toBeUndefined();
    expect(config.agents.defaults.memorySearch).toBeUndefined();
    const agentsMd = fs.readFileSync(path.join(stateDir, 'workspace-main', 'AGENTS.md'), 'utf8');
    expect(agentsMd).toContain('## Memory Conflict Handling');
    expect(agentsMd).toContain('state what the stored memory says');
    expect(agentsMd).toContain('Answer and act using the verified current answer');
    expect(agentsMd).toContain('complete current memory text in `supersedes`');
    expect(agentsMd).toContain('Do not append the correction as a second active fact');
  });

  test('configures OpenClaw chat image attachment limit to 30MB', async () => {
    const sync = await createSync();

    const result = sync.sync('chat-image-attachment-limit');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.agents.defaults.mediaMaxMb).toBe(30);
  });

  test('defaults main-model thinking to medium via agents.defaults.thinkingDefault', async () => {
    const sync = await createSync();

    const result = sync.sync('thinking-default-medium');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.agents.defaults.thinkingDefault).toBe('medium');
  });

  test('uses the OpenClaw 2026.8.1 active transcript compaction threshold', async () => {
    const sync = await createSync();

    const result = sync.sync('transcript-rotation');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.agents.defaults.compaction).toEqual({
      maxActiveTranscriptBytes: '32mb',
      midTurnPrecheck: { enabled: true },
    });
    expect(config.session.maintenance.rotateBytes).toBeUndefined();
  });

  /**
   * 2026-10-10 反馈包 f145df02（364 次工具调用）的治本开关，别删。
   *
   * 引擎每轮都在 pre-prompt 检查里算出 route=compact_only（实测 260120 token /
   * 预算 180000，超 8 万），但那条路的授权只认 provider 上报的 context usage；
   * lobsterai-server 从不上报，估算被判「diagnostic only」后放行 37 次，输出额度
   * 被夹到 1 token，最后报「输出长度上限」。
   *
   * midTurnPrecheck 是引擎自带的另一条授权判据 —— 只看 route，不看估算来源 ——
   * 默认关闭。官方说明它的适用场景是「长工具链会话在回合末压缩前就撑爆」，
   * 正是这个会话。详见 docs/2026-10-10-上下文压缩永不触发-根因与token口径.md。
   */
  test('opens the OpenClaw mid-turn context precheck for long tool-loop sessions', async () => {
    const sync = await createSync();

    const result = sync.sync('mid-turn-precheck');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.agents.defaults.compaction.midTurnPrecheck).toEqual({ enabled: true });
  });

  test('disables optimized OpenClaw heartbeat by default', async () => {
    const sync = await createSync();

    const result = sync.sync('heartbeat-disabled-default');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.agents.defaults.heartbeat).toEqual({
      agentId: 'main',
      every: '0m',
      target: 'none',
      lightContext: true,
      isolatedSession: true,
    });
  });

  test('writes enabled OpenClaw heartbeat cadence when user enables heartbeat', async () => {
    const sync = await createSync({
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
        openClawHeartbeatEnabled: true,
      }),
    });

    const result = sync.sync('heartbeat-enabled');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.agents.defaults.heartbeat).toEqual({
      agentId: 'main',
      every: '1h',
      target: 'none',
      lightContext: true,
      isolatedSession: true,
    });
  });

  test('writes model provider env-proxy transport when system proxy is enabled', async () => {
    const { setSystemProxyEnabled } = await import('./systemProxy');
    setSystemProxyEnabled(true);
    const { OpenClawConfigSync } = await import('./openclawConfigSync');

    const sync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      isEnterprise: () => false,
      getTelegramInstances: () => [],
      getDiscordOpenClawConfig: () => null,
      getDingTalkInstances: () => [],
      getFeishuInstances: () => [],
      getQQInstances: () => [],
      getWecomConfig: () => null,
      getWecomInstances: () => [],
      getPopoInstances: () => [],
      getNimConfig: () => null,
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => null,
      getIMSettings: () => null,
      getSkillsList: () => [],
      getAgents: () => [],
    });

    const result = sync.sync('test');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.providers.openai.request.proxy).toEqual({ mode: 'env-proxy' });
  });

  test('writes managed browser proxy args when system proxy is enabled', async () => {
    const { applySystemProxyEnv, setSystemProxyEnabled } = await import('./systemProxy');
    setSystemProxyEnabled(true);
    applySystemProxyEnv('http://127.0.0.1:7890');

    const sync = await createSync();

    const result = sync.sync('browser-system-proxy');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.browser.extraArgs).toEqual(['--proxy-server=http://127.0.0.1:7890']);
  });

  test('does not write managed browser proxy args in strict browser network mode', async () => {
    const { BrowserNetworkMode } = await import('../../shared/browserWebAccess/constants');
    const { applySystemProxyEnv, setSystemProxyEnabled } = await import('./systemProxy');
    setSystemProxyEnabled(true);
    applySystemProxyEnv('http://127.0.0.1:7890');

    const sync = await createSync({
      getBrowserWebAccessConfig: () => ({
        networkMode: BrowserNetworkMode.Strict,
      }),
    });

    const result = sync.sync('browser-system-proxy-strict');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.browser.extraArgs).toBeUndefined();
    expect(config.browser.ssrfPolicy.dangerouslyAllowPrivateNetwork).toBe(false);
  });

  test('does not write managed browser proxy args when browser proxy following is disabled', async () => {
    const { applySystemProxyEnv, setSystemProxyEnabled } = await import('./systemProxy');
    setSystemProxyEnabled(true);
    applySystemProxyEnv('http://127.0.0.1:7890');

    const sync = await createSync({
      getBrowserWebAccessConfig: () => ({
        followGlobalProxy: false,
      }),
    });

    const result = sync.sync('browser-system-proxy-disabled');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.browser.extraArgs).toBeUndefined();
  });

  test('does not create an agent model allowlist for OpenAI OAuth when system proxy is enabled', async () => {
    const { ProviderName } = await import('../../shared/providers');
    const { setSystemProxyEnabled } = await import('./systemProxy');
    setSystemProxyEnabled(true);
    mockRuntimeState.rawApiConfig = {
      config: {
        baseURL: 'https://api.openai.com/v1',
        apiKey: '',
        model: 'gpt-5.4',
        apiType: 'openai',
      },
      providerMetadata: {
        providerName: ProviderName.OpenAI,
        authType: 'oauth',
        codingPlanEnabled: false,
        supportsImage: true,
        modelName: 'GPT-5.4',
      },
    };
    mockRuntimeState.enabledProviders = [
      {
        providerName: ProviderName.OpenAI,
        baseURL: 'https://api.openai.com/v1',
        apiKey: '',
        apiType: 'openai',
        authType: 'oauth',
        codingPlanEnabled: false,
        models: [{ id: 'gpt-5.4', name: 'GPT-5.4', supportsImage: true }],
      },
      {
        providerName: ProviderName.DeepSeek,
        baseURL: 'https://api.deepseek.com',
        apiKey: 'sk-deepseek',
        apiType: 'openai',
        codingPlanEnabled: false,
        models: [{ id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', supportsImage: false }],
      },
    ];

    const { OpenClawConfigSync } = await import('./openclawConfigSync');

    const sync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      isEnterprise: () => false,
      getTelegramInstances: () => [],
      getDiscordOpenClawConfig: () => null,
      getDingTalkInstances: () => [],
      getFeishuInstances: () => [],
      getQQInstances: () => [],
      getWecomConfig: () => null,
      getWecomInstances: () => [],
      getPopoInstances: () => [],
      getNimConfig: () => null,
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => null,
      getIMSettings: () => null,
      getSkillsList: () => [],
      getAgents: () => [],
    });

    const result = sync.sync('openai-oauth-system-proxy');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.providers.openai).toBeDefined();
    expect(config.models.providers.openai.api).toBe('openai-chatgpt-responses');
    expect(config.models.providers['openai-codex']).toBeUndefined();
    expect(config.models.providers.deepseek).toBeDefined();
    expect(config.agents.defaults.models).toBeUndefined();
    expect(config.agents.defaults.workspace).toBe(path.join(stateDir, 'workspace-main'));
    expect(config.agents.defaults.cwd).toBe(path.resolve(tmpDir));
  });

  test('uses the main agent working directory for default agent cwd', async () => {
    const { OpenClawConfigSync } = await import('./openclawConfigSync');
    const legacyWorkingDirectory = path.join(tmpDir, 'legacy-working-directory');
    const mainAgentWorkingDirectory = path.join(tmpDir, 'main-agent-working-directory');

    const sync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: legacyWorkingDirectory,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      isEnterprise: () => false,
      getTelegramInstances: () => [],
      getDiscordOpenClawConfig: () => null,
      getDingTalkInstances: () => [],
      getFeishuInstances: () => [],
      getQQInstances: () => [],
      getWecomConfig: () => null,
      getWecomInstances: () => [],
      getPopoInstances: () => [],
      getNimConfig: () => null,
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => null,
      getIMSettings: () => null,
      getSkillsList: () => [],
      getAgents: () => [
        {
          id: 'main',
          name: 'Main',
          description: '',
          systemPrompt: '',
          identity: '',
          model: '',
          workingDirectory: mainAgentWorkingDirectory,
          icon: '',
          skillIds: [],
          enabled: true,
          isDefault: true,
          source: 'custom',
          presetId: '',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });

    const result = sync.sync('main-agent-cwd');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const mainEntry = config.agents.entries.main;

    expect(config.agents.defaults.workspace).toBe(path.join(stateDir, 'workspace-main'));
    expect(config.agents.defaults.cwd).toBe(path.resolve(mainAgentWorkingDirectory));
    expect(mainEntry.cwd).toBe(path.resolve(mainAgentWorkingDirectory));
  });

  test('does not copy main USER.md into non-main agent workspaces during sync', async () => {
    const mainWorkspace = path.join(stateDir, 'workspace-main');
    fs.mkdirSync(mainWorkspace, { recursive: true });
    fs.writeFileSync(path.join(mainWorkspace, 'USER.md'), 'main user profile\n', 'utf8');

    const sync = await createSync({
      getAgents: () => [
        {
          id: 'main',
          name: 'Main',
          description: '',
          systemPrompt: '',
          identity: '',
          model: '',
          workingDirectory: '',
          icon: '',
          skillIds: [],
          subagentAllowAgentIds: [],
          enabled: true,
          pinned: false,
          isDefault: true,
          source: 'custom',
          presetId: '',
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 'writer',
          name: 'Writer',
          description: '',
          systemPrompt: 'writer soul',
          identity: 'writer identity',
          model: '',
          workingDirectory: '',
          icon: '',
          skillIds: [],
          subagentAllowAgentIds: [],
          enabled: true,
          pinned: false,
          isDefault: false,
          source: 'custom',
          presetId: '',
          createdAt: 2,
          updatedAt: 2,
        },
      ],
    });

    const result = sync.sync('agent-user-md-isolation');
    expect(result.ok).toBe(true);

    const writerWorkspace = path.join(stateDir, 'workspace-writer');
    expect(fs.readFileSync(path.join(writerWorkspace, 'SOUL.md'), 'utf8')).toBe('writer soul\n');
    expect(fs.readFileSync(path.join(writerWorkspace, 'IDENTITY.md'), 'utf8')).toBe('writer identity\n');
    const writerAgents = fs.readFileSync(path.join(writerWorkspace, 'AGENTS.md'), 'utf8');
    expect(writerAgents).toContain(NEXTWORK_IDENTITY_POLICY_PROMPT);
    expect(writerAgents).not.toContain('writer soul');
    expect(writerAgents).not.toContain('writer identity');
    expect(fs.existsSync(path.join(writerWorkspace, 'USER.md'))).toBe(false);
  });

  test('migrates generated main-agent identity files during every config sync', async () => {
    const mainWorkspace = path.join(stateDir, 'workspace-main');
    fs.mkdirSync(mainWorkspace, { recursive: true });
    fs.writeFileSync(
      path.join(mainWorkspace, 'IDENTITY.md'),
      'Your name is NextWork, a full-scenario personal assistant agent developed by NetEase Youdao. You are available 24/7 and can autonomously handle everyday productivity tasks, including data analysis, PPT creation, video generation, document writing, information search, email workflows, scheduled jobs, and more. You and the user share the same workspace, collaborating to achieve the user\'s goals.',
      'utf8',
    );
    fs.writeFileSync(
      path.join(mainWorkspace, 'SOUL.md'),
      readBundledWorkspaceTemplate('SOUL.md'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(mainWorkspace, 'USER.md'),
      readBundledWorkspaceTemplate('USER.md'),
      'utf8',
    );

    const sync = await createSync();
    const result = sync.sync('main-agent-identity-migration');

    expect(result.ok).toBe(true);
    expect(fs.readFileSync(path.join(mainWorkspace, 'IDENTITY.md'), 'utf8')).toContain('## Role');
    expect(fs.readFileSync(path.join(mainWorkspace, 'IDENTITY.md'), 'utf8')).not.toContain('NetEase Youdao');
    expect(fs.readFileSync(path.join(mainWorkspace, 'SOUL.md'), 'utf8'))
      .toBe('本文件描述角色与风格；留空表示使用产品默认风格。\n');
    expect(fs.readFileSync(path.join(mainWorkspace, 'USER.md'), 'utf8'))
      .toBe('本文件记录稳定的用户偏好与背景；由助手在对话中逐步补充。\n');
  });

  test('preserves user-authored main-agent identity files during config sync', async () => {
    const mainWorkspace = path.join(stateDir, 'workspace-main');
    fs.mkdirSync(mainWorkspace, { recursive: true });
    fs.writeFileSync(path.join(mainWorkspace, 'IDENTITY.md'), 'My custom identity\n', 'utf8');
    fs.writeFileSync(path.join(mainWorkspace, 'SOUL.md'), 'My custom soul\n', 'utf8');

    const sync = await createSync();
    const result = sync.sync('main-agent-custom-identity');

    expect(result.ok).toBe(true);
    expect(fs.readFileSync(path.join(mainWorkspace, 'IDENTITY.md'), 'utf8')).toBe('My custom identity\n');
    expect(fs.readFileSync(path.join(mainWorkspace, 'SOUL.md'), 'utf8')).toBe('My custom soul\n');
  });

  test('merges all server models into existing lobsterai provider and updates image input', async () => {
    mockRuntimeState.proxyPort = 56646;
    mockRuntimeState.serverModels = [
      {
        modelId: 'qwen3.5-plus-YoudaoInner',
        modelName: 'qwen3.5-plus-YoudaoInner',
        provider: 'YoudaoInner',
        apiFormat: 'openai',
        supportsImage: true,
        explicitContextCache: true,
      },
      {
        modelId: 'qwen3.6-plus-YoudaoInner',
        modelName: 'qwen3.6-plus-YoudaoInner',
        provider: 'YoudaoInner',
        apiFormat: 'openai',
        supportsImage: true,
        explicitContextCache: true,
      },
      {
        modelId: 'claude-sonnet-4-6-YoudaoInner',
        modelName: 'claude-sonnet-4-6-YoudaoInner',
        provider: 'YoudaoInner',
        apiFormat: 'anthropic',
        supportsImage: true,
        supportsThinking: true,
        contextWindow: 1_000_000,
        explicitContextCache: true,
      },
      {
        modelId: 'claude-opus-4-YoudaoInner',
        modelName: 'claude-opus-4-YoudaoInner',
        provider: 'YoudaoInner',
        apiFormat: 'anthropic',
        supportsImage: true,
        supportsThinking: true,
      },
      {
        modelId: 'claude-sonnet-4-6',
        modelName: 'Claude Sonnet 4.6 OpenAI Compat',
        provider: 'YoudaoInner',
        apiFormat: 'openai',
        supportsImage: true,
        supportsThinking: true,
        contextWindow: 1_000_000,
        explicitContextCache: true,
      },
      {
        modelId: 'glm-5.1-YoudaoInner',
        provider: 'YoudaoInner',
        apiFormat: 'openai',
        supportsImage: false,
        supportsThinking: true,
      },
      {
        modelId: 'deepseek-v3.2-YoudaoInner',
        provider: 'YoudaoInner',
        apiFormat: 'openai',
        supportsImage: false,
      },
    ];
    mockRuntimeState.rawApiConfig = {
      config: {
        baseURL: 'https://lobsterai-server.youdao.com/api/proxy/v1',
        apiKey: 'access-token',
        model: 'qwen3.5-plus-YoudaoInner',
        apiType: 'openai',
      },
      providerMetadata: {
        providerName: 'lobsterai-server',
        codingPlanEnabled: false,
        supportsImage: false,
        modelName: 'Qwen3.5 Plus',
      },
    };

    const { OpenClawConfigSync } = await import('./openclawConfigSync');

    const sync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      isEnterprise: () => false,
      getTelegramInstances: () => [],
      getDiscordOpenClawConfig: () => null,
      getDingTalkInstances: () => [],
      getFeishuInstances: () => [],
      getQQInstances: () => [],
      getWecomConfig: () => null,
      getWecomInstances: () => [],
      getPopoInstances: () => [],
      getNimConfig: () => null,
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => null,
      getIMSettings: () => null,
      getSkillsList: () => [],
      getAgents: () => [],
    });

    const result = sync.sync('server-models-updated');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const provider = config.models.providers['lobsterai-server'];
    expect(provider.baseUrl).toBe('http://127.0.0.1:56646/v1');
    expect(provider.apiKey).toBe('${LOBSTER_PROXY_TOKEN}');
    expect(JSON.stringify(config)).not.toContain('LOBSTER_APIKEY_SERVER');
    expect(provider.models).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'qwen3.5-plus-YoudaoInner',
        api: 'openai-completions',
        input: ['text', 'image'],
        compat: expect.objectContaining({ cacheControlFormat: 'anthropic' }),
      }),
      expect.objectContaining({
        id: 'qwen3.6-plus-YoudaoInner',
        api: 'openai-completions',
        input: ['text', 'image'],
        compat: expect.objectContaining({ cacheControlFormat: 'anthropic' }),
      }),
      expect.objectContaining({
        id: 'claude-sonnet-4-6-YoudaoInner',
        api: 'anthropic-messages',
        input: ['text', 'image'],
        reasoning: true,
        // 官方声明 1_000_000 原样下发（20 万钳制已于 2026-10-15 撤销）。
        contextWindow: 1_000_000,
      }),
      expect.objectContaining({
        id: 'claude-opus-4-YoudaoInner',
        api: 'anthropic-messages',
        input: ['text', 'image'],
        reasoning: true,
      }),
      expect.objectContaining({
        id: 'claude-sonnet-4-6',
        api: 'openai-completions',
        input: ['text', 'image'],
        reasoning: true,
        // 同上：官方 1_000_000 原样下发。
        contextWindow: 1_000_000,
        compat: expect.objectContaining({ cacheControlFormat: 'anthropic' }),
      }),
      expect.objectContaining({
        id: 'glm-5.1-YoudaoInner',
        api: 'openai-completions',
        input: ['text'],
        reasoning: true,
      }),
      expect.objectContaining({
        id: 'deepseek-v3.2-YoudaoInner',
        api: 'openai-completions',
        input: ['text'],
      }),
    ]));
    // 2026-11-17：第 8 个是 xjyh-ds-flash（手选专用静态注册，见
    // AUTO_FAILOVER_MANUAL_ONLY_MODEL_METADATA 的七道闸提交）；服务端清单 7 个
    // 之外多出的 manual-only 不影响下方逐项断言——each 只核对已知形态。
    expect(provider.models).toHaveLength(8);
    expect(JSON.stringify(provider.models)).toContain('xjyh-ds-flash');
    expect(JSON.stringify(provider.models)).toContain('cacheControlFormat');
    expect(JSON.stringify(provider.models)).not.toContain('supportsLongCacheRetention');
    expect(config.agents.defaults.models).toEqual(expect.objectContaining({
      'lobsterai-server/qwen3.5-plus-YoudaoInner': {
        params: {
          cacheRetention: 'short',
        },
      },
      'lobsterai-server/qwen3.6-plus-YoudaoInner': {
        params: {
          cacheRetention: 'short',
        },
      },
      'lobsterai-server/claude-sonnet-4-6-YoudaoInner': {
        params: {
          cacheRetention: 'short',
        },
      },
      'lobsterai-server/claude-opus-4-YoudaoInner': {
        params: {
          cacheRetention: 'short',
        },
      },
      'lobsterai-server/claude-sonnet-4-6': {
        params: {
          cacheRetention: 'short',
        },
      },
    }));
  });

  // 1106 思维链泄漏修复：kimi-k2.5 / kimi-k2.6（lobsterai 本地 proxy 路）无服务端
  // thinkingConfig / runtime profile 时必须带 reasoning_effort 兜底总闸，否则引擎
  // supportsReasoningEffort 因 usesExplicitProxyLikeEndpoint 默认 false，thinking 档位
  // 意图被静默丢弃，kimi 推理模型偶发把英文思维链写进 content（线上会话 2b613a48）。
  test('writes reasoning_effort compat fallback for lobsterai kimi reasoning models', async () => {
    mockRuntimeState.proxyPort = 56646;
    mockRuntimeState.serverModels = [
      { modelId: 'kimi-k2.6', supportsImage: false },
      { modelId: 'kimi-k2.6-inhouse-ZhiYun', supportsImage: true },
      { modelId: 'glm-5.3', supportsImage: false },
    ];
    mockRuntimeState.rawApiConfig = {
      config: {
        baseURL: 'https://lobsterai-server.youdao.com/api/proxy/v1',
        apiKey: 'access-token',
        model: 'kimi-k2.5',
        apiType: 'openai',
      },
      providerMetadata: {
        providerName: 'lobsterai-server',
        codingPlanEnabled: false,
        supportsImage: false,
        modelName: 'Kimi K2.5',
      },
    };

    const sync = await createSync();

    const result = sync.sync('kimi-reasoning-effort-compat');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const models = config.models.providers['lobsterai-server'].models as Array<{
      id: string;
      compat?: Record<string, unknown>;
    }>;
    // 实测值域（newapi 直连 1106：kimi-k2.5/k2.6/k3 × 四档全部 200 且分离正确）。
    expect(models.find((model) => model.id === 'kimi-k2.5')?.compat).toEqual({
      supportsReasoningEffort: true,
      supportedReasoningEfforts: ['minimal', 'low', 'medium', 'high'],
    });
    // 同族 kimi-k2.6 同样兜底；未实测的 inhouse 变体与 kimi-k3（走 runtime profile）
    // 不扩面。
    expect(models.find((model) => model.id === 'kimi-k2.6')?.compat).toEqual({
      supportsReasoningEffort: true,
      supportedReasoningEfforts: ['minimal', 'low', 'medium', 'high'],
    });
    expect(models.find((model) => model.id === 'kimi-k2.6-inhouse-ZhiYun')?.compat).toBeUndefined();
    // 非 kimi 模型不扩面（effort 值域未知）。
    expect(models.find((model) => model.id === 'glm-5.3')?.compat).toBeUndefined();
  });

  test('writes Claude OpenAI-compatible explicit cache params when server metadata is not loaded', async () => {
    mockRuntimeState.proxyPort = 56646;
    mockRuntimeState.serverModels = [];
    mockRuntimeState.rawApiConfig = {
      config: {
        baseURL: 'https://lobsterai-server.youdao.com/api/proxy/v1',
        apiKey: 'access-token',
        model: 'claude-sonnet-4-6',
        apiType: 'openai',
      },
      providerMetadata: {
        providerName: 'lobsterai-server',
        codingPlanEnabled: false,
        supportsImage: true,
        supportsThinking: true,
        modelName: 'Claude Sonnet 4.6',
      },
    };

    const sync = await createSync();

    const result = sync.sync('server-model-cache-default-without-metadata');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.providers['lobsterai-server'].models).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'claude-sonnet-4-6',
        api: 'openai-completions',
        compat: expect.objectContaining({ cacheControlFormat: 'anthropic' }),
      }),
    ]));
    expect(config.agents.defaults.models).toEqual(expect.objectContaining({
      'lobsterai-server/claude-sonnet-4-6': {
        params: {
          cacheRetention: 'short',
        },
      },
    }));
  });

  test('writes explicit cache params for Anthropic, Qwen, and custom providers', async () => {
    const { ProviderName } = await import('../../shared/providers');

    mockRuntimeState.rawApiConfig = {
      config: {
        baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: 'sk-qwen',
        model: 'qwen3.5-plus',
        apiType: 'openai',
      },
      providerMetadata: {
        providerName: ProviderName.Qwen,
        codingPlanEnabled: false,
        supportsImage: true,
        modelName: 'Qwen3.5 Plus',
      },
    };
    mockRuntimeState.enabledProviders = [
      {
        providerName: ProviderName.Qwen,
        baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: 'sk-qwen',
        apiType: 'openai',
        codingPlanEnabled: false,
        models: [
          { id: 'qwen3.5-plus', name: 'Qwen3.5 Plus', supportsImage: true },
          { id: 'qwen3.6-plus', name: 'Qwen3.6 Plus', supportsImage: true },
          { id: 'qwen3.7-plus', name: 'Qwen3.7 Plus', supportsImage: true },
        ],
      },
      {
        providerName: ProviderName.Anthropic,
        baseURL: 'https://api.anthropic.com',
        apiKey: 'sk-anthropic',
        apiType: 'anthropic',
        codingPlanEnabled: false,
        models: [
          { id: 'claude-opus-4-7', name: 'Claude Opus 4.7', supportsImage: true, supportsThinking: true },
          { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', supportsImage: true, supportsThinking: true },
        ],
      },
      {
        providerName: 'custom_0',
        baseURL: 'https://example.com/v1',
        apiKey: 'sk-custom',
        apiType: 'openai',
        codingPlanEnabled: false,
        models: [
          {
            id: 'claude-opus-4-6',
            name: 'Claude Opus 4.6',
            supportsImage: true,
            customParams: { metadata: 'custom-cache' },
          },
          { id: 'anthropic/claude-sonnet-4-6', name: 'Namespaced Claude Sonnet 4.6', supportsImage: true },
          { id: 'qwen3.5-plus', name: 'Qwen3.5 Plus', supportsImage: true },
          { id: 'qwen3.6-plus', name: 'Qwen3.6 Plus', supportsImage: true },
          { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', supportsImage: false },
          { id: 'gpt-5.5-2026-04-24', name: 'GPT 5.5', supportsImage: true },
        ],
      },
    ];

    const sync = await createSync();

    const result = sync.sync('provider-explicit-cache-defaults');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const modelDefaults = config.agents.defaults.models;

    expect(modelDefaults).toEqual(expect.objectContaining({
      'qwen/qwen3.5-plus': {
        params: {
          cacheRetention: 'short',
        },
      },
      'qwen/qwen3.6-plus': {
        params: {
          cacheRetention: 'short',
        },
      },
      'qwen/qwen3.7-plus': {},
      'anthropic/claude-opus-4-7': {
        params: {
          cacheRetention: 'short',
        },
      },
      'anthropic/claude-sonnet-4-6': {
        params: {
          cacheRetention: 'short',
        },
      },
      'custom_0/claude-opus-4-6': {
        params: {
          cacheRetention: 'short',
          extra_body: {
            metadata: 'custom-cache',
          },
        },
      },
      'custom_0/anthropic/claude-sonnet-4-6': {
        params: {
          cacheRetention: 'short',
        },
      },
      'custom_0/qwen3.5-plus': {
        params: {
          cacheRetention: 'short',
        },
      },
      'custom_0/qwen3.6-plus': {
        params: {
          cacheRetention: 'short',
        },
      },
      'custom_0/deepseek-v4-pro': {},
      'custom_0/gpt-5.5-2026-04-24': {},
    }));

    const qwenModels = config.models.providers.qwen.models;
    const customModels = config.models.providers.custom_0.models;
    for (const modelId of ['qwen3.5-plus', 'qwen3.6-plus']) {
      expect(qwenModels.find((model: { id: string }) => model.id === modelId)?.compat).toEqual(
        expect.objectContaining({ cacheControlFormat: 'anthropic' }),
      );
      expect(customModels.find((model: { id: string }) => model.id === modelId)?.compat).toEqual(
        expect.objectContaining({ cacheControlFormat: 'anthropic' }),
      );
    }
    for (const modelId of ['claude-opus-4-6', 'anthropic/claude-sonnet-4-6']) {
      expect(customModels.find((model: { id: string }) => model.id === modelId)?.compat).toEqual(
        expect.objectContaining({ cacheControlFormat: 'anthropic' }),
      );
    }
    expect(qwenModels.find((model: { id: string }) => model.id === 'qwen3.7-plus')?.compat).toBeUndefined();
    // DeepSeek v4 系必须带 compat.thinkingFormat='deepseek'，否则引擎不启用 DSML 文本过滤
    // （工具调用会以 ｜DSML｜tool_calls 原文漏进气泡，2026-09-15 实测）。它没有 cache
    // params，所以不会是 cacheControlFormat。0918 外层兜底改动 A：无服务端
    // thinkingConfig 时该系模型额外带 reasoning_effort 兜底总闸（四档），开
    // thinkingLevel 档位控制的传递链（断点 A：proxy 端点默认关闸丢 effort）。
    expect(customModels.find((model: { id: string }) => model.id === 'deepseek-v4-pro')?.compat).toEqual(
      {
        thinkingFormat: 'deepseek',
        supportsReasoningEffort: true,
        supportedReasoningEfforts: ['minimal', 'low', 'medium', 'high'],
      },
    );
    // 非 deepseek 模型不扩面（effort 值域未知）。
    expect(customModels.find((model: { id: string }) => model.id === 'gpt-5.5-2026-04-24')?.compat).toBeUndefined();
  });

  test('writes a complete agent model allowlist when any model has custom params', async () => {
    const { ProviderName } = await import('../../shared/providers');

    mockRuntimeState.proxyPort = 56646;
    mockRuntimeState.serverModels = [
      { modelId: 'MiniMax-M2.7-YoudaoInner', supportsImage: false },
      { modelId: 'kimi-k2.6-inhouse-ZhiYun', supportsImage: true },
    ];
    mockRuntimeState.rawApiConfig = {
      config: {
        baseURL: 'https://api.deepseek.com',
        apiKey: 'sk-deepseek',
        model: 'deepseek-v4-flash',
        apiType: 'openai',
      },
      providerMetadata: {
        providerName: ProviderName.DeepSeek,
        codingPlanEnabled: false,
        supportsImage: false,
        modelName: 'DeepSeek V4 Flash',
      },
    };
    mockRuntimeState.enabledProviders = [
      {
        providerName: ProviderName.DeepSeek,
        baseURL: 'https://api.deepseek.com',
        apiKey: 'sk-deepseek',
        apiType: 'openai',
        codingPlanEnabled: false,
        models: [
          {
            id: 'deepseek-v4-flash',
            name: 'DeepSeek V4 Flash',
            supportsImage: false,
            customParams: { reasoning_effort: 'high' },
          },
          {
            id: 'deepseek-v4-pro',
            name: 'DeepSeek V4 Pro',
            supportsImage: false,
          },
        ],
      },
      {
        providerName: 'custom_0',
        baseURL: 'https://example.com/v1',
        apiKey: 'sk-custom',
        apiType: 'openai',
        codingPlanEnabled: false,
        models: [
          {
            id: 'custom-thinking-model',
            name: 'Custom Thinking Model',
            supportsImage: false,
            supportsThinking: true,
            customParams: { reasoning_effort: 'high' },
          },
        ],
      },
    ];

    const sync = await createSync();

    const result = sync.sync('custom-params-complete-model-allowlist');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.providers.deepseek.models).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'deepseek-v4-flash',
        // 静态注册 1_000_000 原样下发。
        contextWindow: 1_000_000,
      }),
      expect.objectContaining({
        id: 'deepseek-v4-pro',
        contextWindow: 1_000_000,
      }),
    ]));
    expect(config.models.providers.custom_0.models).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'custom-thinking-model',
        reasoning: true,
      }),
    ]));
    const modelDefaults = config.agents.defaults.models;

    expect(modelDefaults).toEqual(expect.objectContaining({
      'deepseek/deepseek-v4-flash': {
        params: {
          extra_body: {
            reasoning_effort: 'high',
          },
        },
      },
      'custom_0/custom-thinking-model': {
        params: {
          extra_body: {
            reasoning_effort: 'high',
          },
        },
      },
      'deepseek/deepseek-v4-pro': {},
      'lobsterai-server/MiniMax-M2.7-YoudaoInner': {},
      'lobsterai-server/kimi-k2.6-inhouse-ZhiYun': {},
    }));
    expect(Object.keys(modelDefaults)).toEqual(expect.arrayContaining([
      'deepseek/deepseek-v4-flash',
      'deepseek/deepseek-v4-pro',
      'custom_0/custom-thinking-model',
      'lobsterai-server/MiniMax-M2.7-YoudaoInner',
      'lobsterai-server/kimi-k2.6-inhouse-ZhiYun',
    ]));
  });

  test('activates deterministic Kimi K3 ownership for exact custom and package models', async () => {
    mockRuntimeState.proxyPort = 56646;
    mockRuntimeState.rawApiConfig = {
      config: {
        baseURL: 'https://gateway.example.com/v1',
        apiKey: 'sk-custom',
        model: 'kimi-k3',
        apiType: 'openai',
      },
      providerMetadata: {
        providerName: 'custom_0',
        codingPlanEnabled: false,
        supportsImage: false,
        modelName: 'Kimi K3',
      },
    };
    mockRuntimeState.enabledProviders = [{
      providerName: 'custom_0',
      baseURL: 'https://gateway.example.com/v1',
      apiKey: 'sk-custom',
      apiType: 'openai',
      codingPlanEnabled: false,
      models: [
        {
          id: 'plain-model',
          name: 'Plain Model',
          customParams: { temperature: 0.4 },
        },
        {
          id: 'kimi-k3',
          name: 'Kimi K3',
          customParams: {
            metadata: 'kept',
            temperature: 0.1,
            reasoning_effort: 'low',
            thinking: { type: 'disabled' },
          },
        },
      ],
    }];
    mockRuntimeState.serverModels = [
      {
        modelId: 'kimi-k3-package',
        modelName: 'Kimi K3 Package',
        apiFormat: 'openai',
        runtimeProfile: 'moonshot-kimi-k3',
        supportsImage: false,
        supportsVideo: false,
        supportsThinking: false,
        supportsToolCalling: true,
        agenticReady: true,
        contextWindow: 128_000,
        maxTokens: 1024,
      },
    ];

    const sync = await createSync();
    const { OpenClawConfigImpact } = await import('./openclawConfigImpact');
    const firstSync = sync.sync('kimi-k3-compat');
    expect(firstSync).toMatchObject({
      ok: true,
      restartImpact: OpenClawConfigImpact.Restart,
    });

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const customProvider = config.models.providers.custom_0;
    const serverProvider = config.models.providers['lobsterai-server'];
    const customK3 = customProvider.models.find((model: { id: string }) =>
      model.id === 'kimi-k3');
    const serverK3 = serverProvider.models.find((model: { id: string }) =>
      model.id === 'kimi-k3-package');

    expect(customProvider.api).toBe('lobsterai-model-compat');
    expect(serverProvider.api).toBe('lobsterai-model-compat');
    expect(customProvider.models).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'plain-model', api: 'openai-completions' }),
      expect.objectContaining({ id: 'kimi-k3', api: 'openai-completions' }),
    ]));
    expect(customK3).toMatchObject({
      reasoning: true,
      input: ['text', 'image', 'video'],
      // runtime-profile 短路分支（moonshot-kimi-k3 声明 1_048_576）原样下发；
      // maxTokens 也按声明值校验（1_048_576），输出上限与压缩触发窗口是两件事。
      contextWindow: 1_048_576,
      maxTokens: 1_048_576,
      thinkingLevelMap: {
        off: null,
        minimal: 'max',
        low: 'max',
        medium: 'max',
        high: 'max',
        xhigh: 'max',
        max: 'max',
      },
      compat: {
        maxTokensField: 'max_tokens',
        supportsUsageInStreaming: false,
        requiresStringContent: true,
        supportsReasoningEffort: true,
        supportedReasoningEfforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
    });
    expect(serverK3).toMatchObject({
      api: 'openai-completions',
      reasoning: true,
      input: ['text', 'image', 'video'],
      // 声明值原样下发。
      contextWindow: 1_048_576,
      maxTokens: 1_048_576,
    });
    expect(config.agents.defaults.models['custom_0/kimi-k3']).toEqual({
      params: {
        extra_body: {
          metadata: 'kept',
        },
      },
    });
    expect(config.agents.defaults.models['custom_0/plain-model']).toEqual({
      params: {
        extra_body: {
          temperature: 0.4,
        },
      },
    });
    expect(config.plugins.entries['lobsterai-model-compat']).toEqual({
      enabled: true,
      config: {
        modelProfiles: {
          'custom_0/kimi-k3': 'moonshot-kimi-k3',
          'lobsterai-server/kimi-k3-package': 'moonshot-kimi-k3',
        },
      },
    });
    expect(config.plugins.allow).toContain('lobsterai-model-compat');

    const unchangedSync = sync.sync('kimi-k3-compat-unchanged');
    expect(unchangedSync.ok).toBe(true);
    expect(unchangedSync.restartImpact).toBeUndefined();
    const stableSync = sync.sync('kimi-k3-compat-stable');
    expect(stableSync.changed).toBe(false);
    expect(stableSync.restartImpact).toBeUndefined();
  });

  test('restarts only when Kimi K3 compatibility ownership or profile mapping changes', async () => {
    const { modelCompatConfigChangeRequiresRestart } = await import('./openclawConfigSync');
    const ordinaryConfig = {
      models: {
        providers: {
          custom_0: {
            api: 'openai-completions',
          },
        },
      },
      plugins: {
        entries: {},
      },
    };
    const compatConfig = {
      models: {
        providers: {
          custom_0: {
            api: 'lobsterai-model-compat',
            models: [{ id: 'plain-model', api: 'openai-completions' }],
          },
        },
      },
      plugins: {
        entries: {
          'lobsterai-model-compat': {
            enabled: true,
            config: {
              modelProfiles: {
                'custom_0/my-kimi-prod': 'moonshot-kimi-k3',
              },
            },
          },
        },
      },
    };

    expect(modelCompatConfigChangeRequiresRestart(ordinaryConfig, compatConfig)).toBe(true);
    expect(modelCompatConfigChangeRequiresRestart(compatConfig, ordinaryConfig)).toBe(true);
    expect(modelCompatConfigChangeRequiresRestart(compatConfig, {
      ...compatConfig,
      plugins: {
        entries: {
          'lobsterai-model-compat': {
            enabled: true,
            config: {
              modelProfiles: {
                'custom_0/next-kimi': 'moonshot-kimi-k3',
              },
            },
          },
        },
      },
    })).toBe(true);
    expect(modelCompatConfigChangeRequiresRestart(compatConfig, {
      ...compatConfig,
      models: {
        providers: {
          custom_0: {
            api: 'lobsterai-model-compat',
            models: [
              { id: 'another-plain-model', api: 'openai-completions' },
              { id: 'plain-model', api: 'openai-completions' },
            ],
          },
        },
      },
    })).toBe(false);
    expect(modelCompatConfigChangeRequiresRestart(compatConfig, {
      ...compatConfig,
      plugins: {
        entries: {
          'lobsterai-model-compat': {
            enabled: true,
            config: {
              modelProfiles: compatConfig.plugins.entries['lobsterai-model-compat'].config.modelProfiles,
              thinkingProfiles: {
                'lobsterai-server/deepseek-v4-flash': {
                  options: [
                    { level: 'off', openclawLevel: 'off' },
                    { level: 'high', openclawLevel: 'high' },
                    { level: 'max', openclawLevel: 'xhigh' },
                  ],
                  defaultLevel: 'high',
                },
              },
            },
          },
        },
      },
    })).toBe(true);
  });

  test('assigns mixed-provider compatibility ownership independently of model order', async () => {
    const { finalizeModelCompatibilityOwners } = await import('./openclawConfigSync');
    const buildProviders = (modelIds: string[]) => ({
      custom_0: {
        baseUrl: 'https://gateway.example.com/v1',
        api: 'openai-completions',
        apiKey: '${LOBSTER_APIKEY_CUSTOM_0}',
        auth: 'api_key',
        models: modelIds.map(id => ({
          id,
          name: id,
          api: 'openai-completions',
          input: ['text'],
        })),
      },
    });
    const modelProfiles = {
      'custom_0/my-kimi-prod': 'moonshot-kimi-k3',
    };
    const forward = buildProviders(['plain-model', 'my-kimi-prod']);
    const reverse = buildProviders(['my-kimi-prod', 'plain-model']);

    const forwardResult = finalizeModelCompatibilityOwners(forward as never, modelProfiles);
    const reverseResult = finalizeModelCompatibilityOwners(reverse as never, modelProfiles);

    expect(forwardResult).toEqual(reverseResult);
    expect(forwardResult).toEqual({
      modelProfiles,
      rejectedModelRefs: [],
    });
    for (const providers of [forward, reverse]) {
      expect(providers.custom_0.api).toBe('lobsterai-model-compat');
      expect(Object.fromEntries(
        providers.custom_0.models.map(model => [model.id, model.api]),
      )).toEqual({
        'plain-model': 'openai-completions',
        'my-kimi-prod': 'openai-completions',
      });
    }
  });

  test.each([
    [undefined, 'missing'],
    ['unknown', 'unknown'],
    ['anthropic', 'anthropic'],
  ])(
    'fails closed for Kimi K3 package apiFormat %s',
    async (apiFormat, expectedFormat) => {
      mockRuntimeState.serverModels = [{
        modelId: `package-k3-${expectedFormat}`,
        apiFormat,
        runtimeProfile: 'moonshot-kimi-k3',
      }];

      const sync = await createSync();
      const result = sync.sync(`kimi-k3-package-${expectedFormat}`);

      expect(result).toMatchObject({
        ok: false,
        changed: false,
      });
      expect(result.error).toContain('require apiFormat "openai"');
      expect(result.error).toContain(`package-k3-${expectedFormat} (${expectedFormat})`);
      expect(fs.existsSync(configPath)).toBe(false);
    },
  );

  test('preserves the legacy OpenAI fallback for ordinary package models without apiFormat', async () => {
    mockRuntimeState.proxyPort = 56646;
    mockRuntimeState.serverModels = [{
      modelId: 'ordinary-package-model',
      modelName: 'Ordinary Package Model',
    }];

    const sync = await createSync();
    expect(sync.sync('ordinary-package-api-fallback')).toMatchObject({ ok: true });

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.providers['lobsterai-server'].models).toContainEqual(
      expect.objectContaining({
        id: 'ordinary-package-model',
        api: 'openai-completions',
      }),
    );
  });

  test('writes server thinking profiles without taking over the provider transport', async () => {
    mockRuntimeState.proxyPort = 56646;
    mockRuntimeState.serverModels = [{
      modelId: 'deepseek-v4-flash',
      modelName: 'DeepSeek V4 Flash',
      apiFormat: 'openai',
      supportsThinking: true,
      thinkingConfig: {
        options: [
          { level: 'off', openclawLevel: 'off' },
          { level: 'high', openclawLevel: 'high' },
          { level: 'max', openclawLevel: 'xhigh' },
        ],
        defaultLevel: 'high',
      },
      requestCapabilities: ['lobsterai-options-v1'],
    }];

    const sync = await createSync();
    expect(sync.sync('server-thinking-profile')).toMatchObject({ ok: true });

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.providers['lobsterai-server'].api).toBe('openai-completions');
    expect(config.models.providers['lobsterai-server'].models[0]).toEqual(
      expect.objectContaining({
        thinkingLevelMap: {
          off: 'off',
          minimal: null,
          low: null,
          medium: null,
          high: 'high',
          xhigh: 'xhigh',
        },
        compat: expect.objectContaining({
          supportsReasoningEffort: true,
          supportedReasoningEfforts: ['high', 'xhigh'],
        }),
      }),
    );
    expect(config.plugins.entries['lobsterai-model-compat']).toEqual({
      enabled: true,
      config: {
        thinkingProfiles: {
          'lobsterai-server/deepseek-v4-flash': {
            options: [
              { level: 'off', openclawLevel: 'off' },
              { level: 'high', openclawLevel: 'high' },
              { level: 'max', openclawLevel: 'xhigh' },
            ],
            defaultLevel: 'high',
            requestOptionsVersion: 1,
          },
        },
      },
    });
    expect(config.plugins.allow).toContain('lobsterai-model-compat');
  });

  test('fills the deepseek DSML reasoning-effort fallback only when the server has no thinkingConfig', async () => {
    // 0918 外层兜底改动 A：断点 A 根治——本地 token proxy 端点让引擎
    // supportsReasoningEffort 默认 false，reasoning_effort 被丢。app 侧在服务端
    // 没下发 thinkingConfig 的 deepseek-v4 系上补总闸+四档；服务端下发时服务端
    // 优先（上一测试的 ['high','xhigh'] 已锁），非 deepseek 不扩面。
    mockRuntimeState.proxyPort = 56646;
    mockRuntimeState.serverModels = [
      {
        modelId: 'deepseek-v4-flash',
        modelName: 'DeepSeek V4 Flash',
        apiFormat: 'openai',
        supportsThinking: true,
        // 无 thinkingConfig —— 兜底应当生效
      },
      {
        modelId: 'qwen3.6-flash',
        modelName: 'Qwen3.6 Flash',
        apiFormat: 'openai',
        supportsThinking: true,
      },
    ];

    const sync = await createSync();
    expect(sync.sync('deepseek-effort-fallback')).toMatchObject({ ok: true });

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const models = config.models.providers['lobsterai-server'].models;
    expect(models.find((model: { id: string }) => model.id === 'deepseek-v4-flash')).toEqual(
      expect.objectContaining({
        compat: expect.objectContaining({
          thinkingFormat: 'deepseek',
          supportsReasoningEffort: true,
          supportedReasoningEfforts: ['minimal', 'low', 'medium', 'high'],
        }),
      }),
    );
    // 非 deepseek：无 thinkingConfig 也不开 effort（值域未知不扩面；qwen 系自带
    // cacheControlFormat 与本断言无关）
    const qwenCompat = models.find((model: { id: string }) => model.id === 'qwen3.6-flash')?.compat ?? {};
    expect(qwenCompat).toEqual(expect.not.objectContaining({
      supportsReasoningEffort: expect.anything(),
      supportedReasoningEfforts: expect.anything(),
    }));
  });

  test('keeps legacy thinking transport when the server does not advertise request options', async () => {
    mockRuntimeState.proxyPort = 56646;
    mockRuntimeState.serverModels = [{
      modelId: 'deepseek-v4-flash',
      modelName: 'DeepSeek V4 Flash',
      apiFormat: 'openai',
      supportsThinking: true,
      thinkingConfig: {
        options: [
          { level: 'off', openclawLevel: 'off' },
          { level: 'high', openclawLevel: 'high' },
          { level: 'max', openclawLevel: 'xhigh' },
        ],
        defaultLevel: 'high',
      },
    }];

    const sync = await createSync();
    expect(sync.sync('legacy-server-thinking-profile')).toMatchObject({ ok: true });

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(
      config.plugins.entries['lobsterai-model-compat']
        .config.thinkingProfiles['lobsterai-server/deepseek-v4-flash'],
    ).toEqual({
      options: [
        { level: 'off', openclawLevel: 'off' },
        { level: 'high', openclawLevel: 'high' },
        { level: 'max', openclawLevel: 'xhigh' },
      ],
      defaultLevel: 'high',
    });
  });

  test('skips the Kimi K3 compatibility profile when the extension is unavailable', async () => {
    mockRuntimeState.modelCompatPluginAvailable = false;
    mockRuntimeState.rawApiConfig = {
      config: {
        baseURL: 'https://gateway.example.com/v1',
        apiKey: 'sk-custom',
        model: 'kimi-k3',
        apiType: 'openai',
      },
      providerMetadata: {
        providerName: 'custom_0',
        codingPlanEnabled: false,
      },
    };
    mockRuntimeState.enabledProviders = [{
      providerName: 'custom_0',
      baseURL: 'https://gateway.example.com/v1',
      apiKey: 'sk-custom',
      apiType: 'openai',
      codingPlanEnabled: false,
      models: [{ id: 'kimi-k3', name: 'Kimi K3' }],
    }];

    const sync = await createSync();
    const result = sync.sync('kimi-k3-plugin-missing');

    // 8.1 的 runtime 不再带 lobsterai-model-compat（kimi-k3 原生支持），而且它的
    // zod schema 会拒绝 api='lobsterai-model-compat'——写了会把网关直接打挂。
    // 所以缺插件时正确的做法是"不落兼容引用"，而不是让整次同步失败：真正会触发
    // required-refs 门的是悬空引用（provider.api 指向 compat 却没有该插件）。
    // 这里守住两件事：同步成功，且配置里没有任何兼容层痕迹。
    expect(result).toMatchObject({ ok: true });
    expect(fs.existsSync(configPath)).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.providers.custom_0.api).toBe('openai-completions');
    expect(config.plugins.entries['lobsterai-model-compat']).toBeUndefined();
  });

  test('rejects compatibility ownership when the configured model ref is absent', async () => {
    const { finalizeModelCompatibilityOwners } = await import('./openclawConfigSync');
    const providers = {
      custom_0: {
        baseUrl: 'https://gateway.example.com/v1',
        api: 'openai-completions',
        apiKey: '${LOBSTER_APIKEY_CUSTOM_0}',
        auth: 'api_key',
        models: [{
          id: 'plain-model',
          name: 'Plain Model',
          api: 'openai-completions',
          input: ['text'],
        }],
      },
    };

    const result = finalizeModelCompatibilityOwners(providers as never, {
      'custom_0/missing-kimi': 'moonshot-kimi-k3',
    });

    expect(result).toEqual({
      modelProfiles: {},
      rejectedModelRefs: ['custom_0/missing-kimi'],
    });
    expect(providers.custom_0.api).toBe('openai-completions');
  });

  test('removes stale agent model allowlist when no model has custom params', async () => {
    fs.writeFileSync(configPath, JSON.stringify({
      agents: {
        defaults: {
          models: {
            'lobsterai-server/MiniMax-M2.7-YoudaoInner': {},
          },
        },
      },
    }, null, 2));

    const sync = await createSync();

    const result = sync.sync('remove-stale-model-allowlist');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.agents.defaults.models).toBeUndefined();
  });

  test('enables media generation plugin when media entitlement is available', async () => {
    mockRuntimeState.bundledThirdPartyExtensionsDir = path.join(tmpDir, 'runtime', 'third-party-extensions');
    const sync = await createSync({
      canUseMediaGeneration: () => true,
      getMediaCallbackUrl: () => 'http://127.0.0.1:5175/media-callback',
    });

    const result = sync.sync('media-entitlement-enabled');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.entries['lobster-media-generation']).toEqual({
      enabled: true,
      config: {
        callbackUrl: 'http://127.0.0.1:5175/media-callback',
        secret: '${LOBSTER_MCP_BRIDGE_SECRET}',
        requestTimeoutMs: 150000,
      },
    });
    expect(config.plugins.allow).toContain('lobster-media-generation');
    expect(config.plugins.load.paths).toContain(mockRuntimeState.bundledThirdPartyExtensionsDir);
    expect(config.tools.deny).not.toContain('generate_image');
    expect(config.tools.deny).not.toContain('image_generate');
    expect(config.tools.deny).not.toContain('video_generate');
  });

  test('keeps media generation plugin configured without media entitlement', async () => {
    const sync = await createSync({
      canUseMediaGeneration: () => false,
      getMediaCallbackUrl: () => 'http://127.0.0.1:5175/media-callback',
    });

    const result = sync.sync('media-entitlement-disabled');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.entries['lobster-media-generation']).toEqual({
      enabled: true,
      config: {
        callbackUrl: 'http://127.0.0.1:5175/media-callback',
        secret: '${LOBSTER_MCP_BRIDGE_SECRET}',
        requestTimeoutMs: 150000,
      },
    });
    expect(config.plugins.allow).toContain('lobster-media-generation');
    expect(config.tools.deny).not.toContain('generate_image');
    expect(config.tools.deny).not.toContain('image_generate');
    expect(config.tools.deny).not.toContain('video_generate');
  });

  test('declares and allowlists the bundled xai plugin so its compat hooks load', async () => {
    const sync = await createSync();

    const result = sync.sync('xai-plugin-declared');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.entries.xai).toEqual({ enabled: true });
    // plugins.allow is a strict allowlist once non-empty — without this entry
    // the xai plugin never loads and grok models lose their reasoningEffort
    // compat (xAI rejects the parameter for every model except grok-4.3).
    expect(config.plugins.allow).toContain('xai');
  });

  test.each([true, false])('syncs memory switch %s without unloading the write protection plugin', async memoryEnabled => {
    const sync = await createSync({
      getCoworkConfig: () => ({ workingDirectory: tmpDir, memoryEnabled, embeddingEnabled: false }),
      getMemoryWriteCallbackUrl: () => 'http://127.0.0.1:12345' + MemoryWrite.BridgePath,
    });
    expect(sync.sync('memory-toggle').ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.memory.search.enabled).toBe(memoryEnabled);
    expect(config.plugins.slots.memory).toBe(memoryEnabled ? 'memory-core' : 'none');
    expect(config.plugins.entries[MemoryWrite.PluginId]).toEqual({ enabled: true, config: {
      allowWrite: memoryEnabled,
      callbackUrl: 'http://127.0.0.1:12345' + MemoryWrite.BridgePath,
      secret: '${LOBSTER_MCP_BRIDGE_SECRET}',
      requestTimeoutMs: 15_000,
    } });
    expect(config.plugins.allow).toContain(MemoryWrite.PluginId);
  });

  test('does not enable writes before the bridge is ready', async () => {
    const sync = await createSync({ getCoworkConfig: () => ({ workingDirectory: tmpDir, memoryEnabled: true }) });
    expect(sync.sync('memory-no-bridge').ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.entries[MemoryWrite.PluginId].config.allowWrite).toBe(false);
    expect(config.plugins.entries[MemoryWrite.PluginId].enabled).toBe(true);
  });

  test('keeps memory-core selected and explicitly disables dreaming when dreaming is off', async () => {
    fs.writeFileSync(configPath, JSON.stringify({
      plugins: {
        entries: {
          'memory-core': {
            enabled: true,
            config: {
              retention: {
                shortTermDays: 14,
              },
              dreaming: {
                enabled: true,
                frequency: '0 3 * * *',
              },
            },
          },
        },
      },
    }, null, 2));

    const sync = await createSync({
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: true,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
        dreamingEnabled: false,
        dreamingFrequency: '0 3 * * *',
      }),
    });

    const result = sync.sync('dreaming-disabled-cleanup');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.slots.memory).toBe('memory-core');
    expect(config.plugins.allow).toContain('memory-core');
    expect(config.plugins.entries['memory-core']).toEqual({
      enabled: true,
      config: {
        retention: {
          shortTermDays: 14,
        },
        dreaming: {
          enabled: false,
        },
      },
    });
  });

  test('writes enabled memory-core dreaming config when dreaming is on', async () => {
    const sync = await createSync({
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: true,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
        dreamingEnabled: true,
        dreamingFrequency: '0 4 * * *',
      }),
    });

    const result = sync.sync('dreaming-enabled');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.slots.memory).toBe('memory-core');
    expect(config.plugins.allow).toContain('memory-core');
    expect(config.plugins.entries['memory-core']).toEqual({
      enabled: true,
      config: {
        dreaming: {
          enabled: true,
          frequency: '0 4 * * *',
        },
      },
    });
  });

  test('maps OpenAI OAuth mode to the ChatGPT Responses provider', async () => {
    const { AuthType, OpenClawApi, OpenClawProviderId, ProviderName } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const selection = buildProviderSelection({
      apiKey: '',
      baseURL: 'https://api.openai.com/v1',
      modelId: 'gpt-5.4',
      apiType: 'openai',
      providerName: ProviderName.OpenAI,
      authType: 'oauth',
      codingPlanEnabled: false,
      supportsImage: true,
      modelName: 'GPT-5.4',
    });

    expect(selection.providerId).toBe(OpenClawProviderId.OpenAI);
    expect(selection.primaryModel).toBe(`${OpenClawProviderId.OpenAI}/gpt-5.4`);
    expect(selection.providerConfig.baseUrl).toBe('https://chatgpt.com/backend-api/codex');
    expect(selection.providerConfig.api).toBe(OpenClawApi.OpenAIChatGPTResponses);
    expect(selection.providerConfig.auth).toBe(AuthType.OAuth);
    expect(selection.providerConfig).not.toHaveProperty('headers');
    expect(selection.providerConfig).not.toHaveProperty('apiKey');
  });

  test('maps MiniMax OAuth mode to the MiniMax portal provider', async () => {
    const { AuthType, OpenClawApi, OpenClawProviderId, ProviderName } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const selection = buildProviderSelection({
      apiKey: 'oauth-token',
      baseURL: 'https://api.minimaxi.com/anthropic',
      modelId: 'MiniMax-M3',
      apiType: 'anthropic',
      providerName: ProviderName.Minimax,
      authType: 'oauth',
      codingPlanEnabled: false,
      supportsImage: true,
      supportsThinking: true,
      modelName: 'MiniMax M3',
    });

    expect(selection.providerId).toBe(OpenClawProviderId.MinimaxPortal);
    expect(selection.primaryModel).toBe(`${OpenClawProviderId.MinimaxPortal}/MiniMax-M3`);
    expect(selection.providerConfig.api).toBe(OpenClawApi.AnthropicMessages);
    expect(selection.providerConfig.auth).toBe(AuthType.OAuth);
    expect(selection.providerConfig.apiKey).toBe('${LOBSTER_APIKEY_MINIMAX}');
    expect(selection.providerConfig.models[0].maxTokens).toBe(131_072);
  });

  // 2026-09-17 月饼 PDF 案例：LobsterAI completions 路目录不带 maxTokens 时
  // 请求体缺 max_tokens，网关默认 8192 顶 → reasoning 挤占后工具调用截断。
  // 兜底值 32768（网关实测可用，为长工具脚本保留足够输出空间）。
  test('LobsterAI completions models default to a 32768 output cap when no maxTokens is supplied', async () => {
    const { OpenClawProviderId, ProviderName } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const selection = buildProviderSelection({
      apiKey: '',
      baseURL: 'https://api.lobsterai.com/v1',
      modelId: 'deepseek-v4-flash-0731',
      apiType: 'openai',
      providerName: ProviderName.LobsteraiServer,
      supportsThinking: true,
    });

    expect(selection.providerId).toBe(OpenClawProviderId.LobsteraiServer);
    expect(selection.providerConfig.models[0].maxTokens).toBe(32_768);
  });

  test('server-supplied maxTokens still overrides the LobsterAI completions default', async () => {
    const { ProviderName } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const selection = buildProviderSelection({
      apiKey: '',
      baseURL: 'https://api.lobsterai.com/v1',
      modelId: 'qwen3.6-flash',
      apiType: 'openai',
      providerName: ProviderName.LobsteraiServer,
      maxTokens: 32_000,
      contextWindow: 1_000_000,
    });

    expect(selection.providerConfig.models[0].maxTokens).toBe(32_000);
  });

  // 下发给引擎的窗口按声明值原样透传。2026-10-08 曾统一钳到 20 万，为的是让引擎的
  // 自动压缩真的触发（压缩贴着「声明窗口 − reserve」启动，而服务端清单给这些模型
  // 声明 100 万，实测 99 轮、53.5 万 token 仍未压过）。2026-10-15 撤销该钳制（用户
  // 拍板）：20 万远小于后端声明的真实窗口，落到用户侧就是「没执行一点内容就说这次
  // 对话已经装不下了」—— 诊断包 a382a471 的日报任务会话，deepseek-v4.1-flash 后端
  // 声明 1_000_000，引擎却按 contextTokenBudget=200000 判溢。
  test('passes the engine-facing context window through unchanged', async () => {
    const { ProviderName } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    // 调用方显式声明 100 万 → 原样下发
    const explicit = buildProviderSelection({
      apiKey: '',
      baseURL: 'https://api.lobsterai.com/v1',
      modelId: 'qwen3.6-flash',
      apiType: 'openai',
      providerName: ProviderName.LobsteraiServer,
      contextWindow: 1_000_000,
    });
    expect(explicit.providerConfig.models[0].contextWindow).toBe(1_000_000);

    // 服务端清单静态注册值（constants.ts 给 qwen3.6-flash 注册的就是 1_000_000）同样原样——
    // 真实长会话走的正是这条：调用方不传 contextWindow，由 registry 兜出静态值。
    const fromCatalog = buildProviderSelection({
      apiKey: '',
      baseURL: 'https://api.lobsterai.com/v1',
      modelId: 'qwen3.6-flash',
      apiType: 'openai',
      providerName: ProviderName.LobsteraiServer,
    });
    expect(fromCatalog.providerConfig.models[0].contextWindow).toBe(1_000_000);

    // 小窗口模型原样透传（不引入魔法上调）
    const smallWindow = buildProviderSelection({
      apiKey: '',
      baseURL: 'https://api.lobsterai.com/v1',
      modelId: 'qwen3.6-flash',
      apiType: 'openai',
      providerName: ProviderName.LobsteraiServer,
      contextWindow: 128_000,
    });
    expect(smallWindow.providerConfig.models[0].contextWindow).toBe(128_000);
  });

  // 调试开关（NEXTWORK_DEBUG_CONTEXT_WINDOW_CEILING）用来压窗口、复现「这次对话已经
  // 装不下了」的压缩卡片。三种取值：正数＝按它压；显式 0 或非数字＝明确不夹（等于
  // 线上最终态，也是本文件 beforeEach 的桩）；不设＝走源码里的临时常量。
  test('NEXTWORK_DEBUG_CONTEXT_WINDOW_CEILING controls the engine-facing ceiling', async () => {
    const { ProviderName } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const build = (contextWindow: number) => buildProviderSelection({
      apiKey: '',
      baseURL: 'https://api.lobsterai.com/v1',
      modelId: 'qwen3.6-flash',
      apiType: 'openai',
      providerName: ProviderName.LobsteraiServer,
      contextWindow,
    });

    vi.stubEnv('NEXTWORK_DEBUG_CONTEXT_WINDOW_CEILING', '8000');
    expect(build(1_000_000).providerConfig.models[0].contextWindow).toBe(8_000);

    // 显式 0：明确「不夹」，优先级高于源码里的临时常量。
    vi.stubEnv('NEXTWORK_DEBUG_CONTEXT_WINDOW_CEILING', '0');
    expect(build(1_000_000).providerConfig.models[0].contextWindow).toBe(1_000_000);

    // 非数字同样按「不夹」处理
    vi.stubEnv('NEXTWORK_DEBUG_CONTEXT_WINDOW_CEILING', 'not-a-number');
    expect(build(1_000_000).providerConfig.models[0].contextWindow).toBe(1_000_000);

    // 小窗口模型永不被上调
    expect(build(128_000).providerConfig.models[0].contextWindow).toBe(128_000);
  });

  test('non-LobsterAI completions providers keep their own maxTokens defaults', async () => {
    const { ProviderName } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const selection = buildProviderSelection({
      apiKey: '',
      baseURL: 'https://api.moonshot.cn/v1',
      modelId: 'kimi-k3',
      apiType: 'openai',
      providerName: ProviderName.Moonshot,
    });

    // "their own defaults" now resolves to the catalog entry: kimi-k3 is
    // registered with maxTokens 1_048_576 in shared/providers/constants.ts, so
    // descriptor.modelDefaults wins over the 8_192 fallback. What this test still
    // guards is the original point — the LobsterAI 32_768 default does not leak
    // into other providers.
    // NOTE: 1_048_576 equals kimi-k3's contextWindow and is a suspicious output
    // ceiling for an openai-completions lane; constants.ts:298 is tracked
    // separately and deliberately not changed here.
    expect(selection.providerConfig.models[0].maxTokens).toBe(1_048_576);
  });

  test('maps xAI OAuth mode to the xai provider without an apiKey', async () => {
    const { AuthType, OpenClawApi, OpenClawProviderId, ProviderName } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const selection = buildProviderSelection({
      apiKey: '',
      baseURL: 'https://api.x.ai/v1',
      modelId: 'grok-4.3',
      apiType: 'openai',
      providerName: ProviderName.Xai,
      authType: 'oauth',
      codingPlanEnabled: false,
      supportsImage: true,
      supportsThinking: true,
      modelName: 'Grok 4.3',
    });

    expect(selection.providerId).toBe(OpenClawProviderId.Xai);
    expect(selection.primaryModel).toBe(`${OpenClawProviderId.Xai}/grok-4.3`);
    expect(selection.providerConfig.baseUrl).toBe('https://api.x.ai/v1');
    expect(selection.providerConfig.api).toBe(OpenClawApi.OpenAIResponses);
    expect(selection.providerConfig.auth).toBe(AuthType.OAuth);
    expect(selection.providerConfig).not.toHaveProperty('apiKey');
  });

  test('keeps xAI API key mode on the env-var placeholder', async () => {
    const { AuthType, OpenClawApi, OpenClawProviderId, ProviderName } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const selection = buildProviderSelection({
      apiKey: 'xai-key',
      baseURL: 'https://api.x.ai/v1',
      modelId: 'grok-4.3',
      apiType: 'openai',
      providerName: ProviderName.Xai,
      authType: 'apikey',
      codingPlanEnabled: false,
      supportsImage: true,
      modelName: 'Grok 4.3',
    });

    expect(selection.providerId).toBe(OpenClawProviderId.Xai);
    expect(selection.providerConfig.api).toBe(OpenClawApi.OpenAIResponses);
    expect(selection.providerConfig.auth).toBe(AuthType.ApiKey);
    expect(selection.providerConfig.apiKey).toBe('${LOBSTER_APIKEY_XAI}');
  });

  test.each([
    [ProviderName.OpenAI, 'gpt-5.6-sol', 'https://api.openai.com/v1', 1_050_000],
    [ProviderName.OpenAI, 'gpt-5.6-terra', 'https://api.openai.com/v1', 1_050_000],
    [ProviderName.OpenAI, 'gpt-5.6-luna', 'https://api.openai.com/v1', 1_050_000],
    [ProviderName.Xai, 'grok-4.5', 'https://api.x.ai/v1', 500_000],
  ])('writes official context metadata for %s/%s', async (providerName, modelId, baseURL, contextWindow) => {
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const selection = buildProviderSelection({
      apiKey: 'test-key',
      baseURL,
      modelId,
      apiType: 'openai',
      providerName,
      authType: 'apikey',
      codingPlanEnabled: false,
      supportsImage: false,
      supportsThinking: false,
      modelName: modelId,
    });

    // 官方声明的 50–105 万窗口原样下发；maxTokens 不受影响。
    expect(selection.providerConfig.models[0]).toMatchObject({
      id: modelId,
      input: ['text', 'image'],
      reasoning: true,
      contextWindow,
    });
  });

  test('keeps MiniMax API key mode on the standard MiniMax provider', async () => {
    const { AuthType, OpenClawApi, OpenClawProviderId, ProviderName } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const selection = buildProviderSelection({
      apiKey: 'sk-minimax',
      baseURL: 'https://api.minimaxi.com/anthropic',
      modelId: 'MiniMax-M2.7',
      apiType: 'anthropic',
      providerName: ProviderName.Minimax,
      authType: 'apikey',
      codingPlanEnabled: false,
      supportsImage: false,
      modelName: 'MiniMax M2.7',
    });

    expect(selection.providerId).toBe(OpenClawProviderId.Minimax);
    expect(selection.primaryModel).toBe(`${OpenClawProviderId.Minimax}/MiniMax-M2.7`);
    expect(selection.providerConfig.api).toBe(OpenClawApi.AnthropicMessages);
    expect(selection.providerConfig.auth).toBe(AuthType.ApiKey);
    // MiniMax 官方声明 204_800 原样下发；maxTokens 不受影响。
    expect(selection.providerConfig.models[0].contextWindow).toBe(204_800);
    expect(selection.providerConfig.models[0].maxTokens).toBe(131_072);
  });

  test('resolves OpenClaw catalog maxTokens by provider and model id', async () => {
    const { resolveOpenClawCatalogModelMaxTokens } = await import('./openclawModelCatalog');

    expect(resolveOpenClawCatalogModelMaxTokens('minimax', 'MiniMax-M3')).toBe(131_072);
    expect(resolveOpenClawCatalogModelMaxTokens('minimax-portal', 'MiniMax-M3')).toBe(131_072);
    expect(resolveOpenClawCatalogModelMaxTokens('anthropic', 'claude-sonnet-4-6')).toBe(64_000);
    expect(resolveOpenClawCatalogModelMaxTokens('custom_0', 'MiniMax-M3')).toBeUndefined();
  });

  test('writes OpenClaw default maxTokens for unknown Anthropic-format custom providers', async () => {
    const { OpenClawApi } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const selection = buildProviderSelection({
      apiKey: 'sk-custom',
      baseURL: 'https://api.example.com/anthropic',
      modelId: 'custom-claude-compatible',
      apiType: 'anthropic',
      providerName: 'custom_0',
      authType: 'apikey',
      codingPlanEnabled: false,
      supportsImage: false,
      modelName: 'Custom Claude Compatible',
      contextWindow: 1_000_000,
    });

    expect(selection.providerConfig.api).toBe(OpenClawApi.AnthropicMessages);
    // 输入声明 1_000_000 原样下发；maxTokens 不受影响。
    expect(selection.providerConfig.models[0].contextWindow).toBe(1_000_000);
    expect(selection.providerConfig.models[0].maxTokens).toBe(8192);
  });

  test('does not use OpenClaw catalog maxTokens when custom provider id does not match', async () => {
    const { OpenClawApi } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const selection = buildProviderSelection({
      apiKey: 'sk-custom',
      baseURL: 'https://api.example.com/anthropic',
      modelId: 'MiniMax-M3',
      apiType: 'anthropic',
      providerName: 'custom_0',
      authType: 'apikey',
      codingPlanEnabled: false,
      supportsImage: true,
      supportsThinking: true,
      modelName: 'MiniMax M3',
    });

    expect(selection.providerConfig.api).toBe(OpenClawApi.AnthropicMessages);
    // registry 兜出的声明值 1_000_000 原样下发；maxTokens 不受影响。
    expect(selection.providerConfig.models[0].contextWindow).toBe(1_000_000);
    expect(selection.providerConfig.models[0].maxTokens).toBe(8192);
  });

  test('repairs stale image capability for known Qwen models before writing OpenClaw input', async () => {
    const { OpenClawProviderId, ProviderName } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const qwenSelection = buildProviderSelection({
      apiKey: 'sk-test',
      baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      modelId: 'qwen3.6-plus',
      apiType: 'openai',
      providerName: ProviderName.Qwen,
      codingPlanEnabled: true,
      supportsImage: false,
      modelName: 'qwen3.6-plus',
    });
    expect(qwenSelection.providerId).toBe(OpenClawProviderId.Qwen);
    expect(qwenSelection.primaryModel).toBe(`${OpenClawProviderId.Qwen}/qwen3.6-plus`);
    expect(qwenSelection.providerId).not.toBe('qwen-portal');
    expect(qwenSelection.providerId).not.toBe('qwen-oauth');
    expect(qwenSelection.providerConfig.models[0].input).toEqual(['text', 'image']);

    const customSelection = buildProviderSelection({
      apiKey: 'sk-test',
      baseURL: 'https://example.com/v1',
      modelId: 'qwen3.6-plus',
      apiType: 'openai',
      providerName: 'custom_0',
      supportsImage: false,
      modelName: 'qwen3.6-plus',
    });
    expect(customSelection.providerId).toBe('custom_0');
    expect(customSelection.primaryModel).toBe('custom_0/qwen3.6-plus');
    expect(customSelection.providerConfig.models[0].input).toEqual(['text', 'image']);
  });

  test('marks DeepSeek, Xiaomi, and known GLM models as reasoning-capable', async () => {
    const { OpenClawApi, ProviderName } = await import('../../shared/providers');
    const { buildProviderSelection } = await import('./openclawConfigSync');

    const deepseekSelection = buildProviderSelection({
      apiKey: 'sk-test',
      baseURL: 'https://api.deepseek.com',
      modelId: 'deepseek-v4-pro',
      apiType: 'openai',
      providerName: ProviderName.DeepSeek,
      supportsImage: false,
      modelName: 'DeepSeek V4 Pro',
    });
    expect(deepseekSelection.providerConfig.api).toBe(OpenClawApi.OpenAICompletions);
    expect(deepseekSelection.providerConfig.models[0].reasoning).toBe(true);

    const xiaomiSelection = buildProviderSelection({
      apiKey: 'sk-test',
      baseURL: 'https://api.xiaomimimo.com/v1/chat/completions',
      modelId: 'mimo-any-model',
      apiType: 'openai',
      providerName: ProviderName.Xiaomi,
      supportsImage: false,
      modelName: 'MiMo Any Model',
    });
    expect(xiaomiSelection.providerConfig.baseUrl).toBe('https://api.xiaomimimo.com/v1');
    expect(xiaomiSelection.providerConfig.api).toBe(OpenClawApi.OpenAICompletions);
    expect(xiaomiSelection.providerConfig.models[0].reasoning).toBe(true);

    const zhipuGlmSelection = buildProviderSelection({
      apiKey: 'sk-test',
      baseURL: 'https://open.bigmodel.cn/api/paas/v4',
      modelId: 'glm-5.1',
      apiType: 'openai',
      providerName: ProviderName.Zhipu,
      supportsImage: false,
      modelName: 'GLM 5.1',
    });
    expect(zhipuGlmSelection.providerId).toBe('zai');
    expect(zhipuGlmSelection.providerConfig.models[0].reasoning).toBe(true);

    const qianfanGlmSelection = buildProviderSelection({
      apiKey: 'sk-test',
      baseURL: 'https://qianfan.baidubce.com/v2',
      modelId: 'glm-5.1',
      apiType: 'openai',
      providerName: ProviderName.Qianfan,
      supportsImage: false,
      modelName: 'GLM 5.1',
    });
    expect(qianfanGlmSelection.providerId).toBe('qianfan');
    expect(qianfanGlmSelection.providerConfig.models[0].reasoning).toBe(true);

    const openAiSelection = buildProviderSelection({
      apiKey: 'sk-test',
      baseURL: 'https://api.openai.com/v1',
      modelId: 'gpt-5.5',
      apiType: 'openai',
      providerName: ProviderName.OpenAI,
      supportsImage: true,
      modelName: 'GPT-5.5',
    });
    expect(openAiSelection.providerConfig.models[0].reasoning).toBe(true);

    const anthropicSelection = buildProviderSelection({
      apiKey: 'sk-test',
      baseURL: 'https://api.anthropic.com',
      modelId: 'claude-opus-4-7',
      apiType: 'anthropic',
      providerName: ProviderName.Anthropic,
      supportsImage: true,
      modelName: 'Claude Opus 4.7',
    });
    expect(anthropicSelection.providerConfig.models[0].reasoning).toBe(true);

    const geminiSelection = buildProviderSelection({
      apiKey: 'sk-test',
      baseURL: 'https://generativelanguage.googleapis.com/v1beta',
      modelId: 'gemini-3.1-flash-lite',
      apiType: undefined,
      providerName: ProviderName.Gemini,
      supportsImage: true,
      modelName: 'Gemini 3.1 Flash Lite',
    });
    expect(geminiSelection.providerConfig.models[0].reasoning).toBe(true);

    const customSelection = buildProviderSelection({
      apiKey: 'sk-test',
      baseURL: 'https://example.com/v1',
      modelId: 'custom-thinking-model',
      apiType: 'openai',
      providerName: 'custom_0',
      supportsImage: false,
      supportsThinking: true,
      modelName: 'Custom Thinking Model',
    });
    expect(customSelection.providerConfig.api).toBe(OpenClawApi.OpenAICompletions);
    expect(customSelection.providerConfig.models[0].reasoning).toBe(true);

    const customParamsOnlySelection = buildProviderSelection({
      apiKey: 'sk-test',
      baseURL: 'https://example.com/v1',
      modelId: 'custom-thinking-model',
      apiType: 'openai',
      providerName: 'custom_0',
      supportsImage: false,
      modelName: 'Custom Params Only Model',
    });
    expect(customParamsOnlySelection.providerConfig.models[0].reasoning).toBeUndefined();
  });

  test('writes Telegram streaming in the nested schema expected by current OpenClaw', async () => {
    const { OpenClawConfigSync } = await import('./openclawConfigSync');

    const sync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      isEnterprise: () => false,
      getTelegramInstances: () => [{
        enabled: true,
        botToken: 'tg-token',
        instanceId: 'tg-inst-001',
        instanceName: 'Test Telegram',
        dmPolicy: 'open',
        allowFrom: ['*'],
        groupPolicy: 'allowlist',
        groupAllowFrom: [],
        groups: { '*': { requireMention: true } },
        historyLimit: 50,
        replyToMode: 'off',
        linkPreview: true,
        streaming: 'off',
        mediaMaxMb: 5,
        proxy: '',
        webhookUrl: '',
        webhookSecret: '',
        debug: false,
      }],
      getDiscordOpenClawConfig: () => null,
      getDingTalkInstances: () => [],
      getFeishuInstances: () => [],
      getQQInstances: () => [],
      getWecomConfig: () => null,
      getWecomInstances: () => [],
      getPopoInstances: () => [],
      getNimConfig: () => null,
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => null,
      getIMSettings: () => null,
      getSkillsList: () => [],
      getAgents: () => [],
    });

    const result = sync.sync('test');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const accounts = config.channels.telegram.accounts;
    const accountKey = Object.keys(accounts)[0];
    expect(accounts[accountKey].streaming).toEqual({ mode: 'off' });
  });

  test('does not inject unsupported _agentBinding channel metadata and requests restart when bindings change', async () => {
    const { OpenClawConfigSync } = await import('./openclawConfigSync');

    const baseDeps = {
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      isEnterprise: () => false,
      getTelegramOpenClawConfig: () => null,
      getDiscordOpenClawConfig: () => null,
      getDingTalkInstances: () => [{
        enabled: true,
        clientId: 'ding-client-id',
        clientSecret: 'ding-secret',
        dmPolicy: 'open',
        allowFrom: ['*'],
        groupPolicy: 'open',
        sessionTimeout: 0,
        separateSessionByConversation: false,
        groupSessionScope: 'group',
        sharedMemoryAcrossConversations: false,
        gatewayBaseUrl: '',
        debug: false,
        instanceId: 'b8a32c47-c852-4ad2-bbfa-631797fc56ea',
        instanceName: 'DingTalk Bot 1',
      }],
      getFeishuInstances: () => [],
      getQQInstances: () => [],
      getWecomConfig: () => null,
      getWecomInstances: () => [],
      getPopoInstances: () => [],
      getNimConfig: () => null,
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => null,
      getSkillsList: () => [],
      getAgents: () => [{
        id: 'worker-agent',
        enabled: true,
        name: 'Worker Agent',
        prompt: '',
        model: 'openai/gpt-test',
        source: 'user',
      }],
    };

    let currentBindings: Record<string, string> = {};
    const sync = new OpenClawConfigSync({
      ...baseDeps,
      getIMSettings: () => ({
        platformAgentBindings: currentBindings,
      }),
    } as never);

    expect(sync.sync('baseline').ok).toBe(true);

    currentBindings = {
      'dingtalk:b8a32c47-c852-4ad2-bbfa-631797fc56ea': 'worker-agent',
    };
    const result = sync.sync('binding-changed');

    expect(result.ok).toBe(true);
    expect(result.bindingsChanged).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.channels['dingtalk-connector']).not.toHaveProperty('_agentBinding');
    expect(config.channels).not.toHaveProperty('dingtalk');
    expect(config.bindings).toEqual([
      {
        agentId: 'worker-agent',
        match: {
          channel: 'dingtalk-connector',
          accountId: 'b8a32c47',
        },
      },
      { agentId: 'main', match: { channel: 'dingtalk-connector', accountId: '*' } },
      { agentId: 'main', match: { channel: 'openclaw-weixin', accountId: '*' } },
    ]);
  });

  test('writes platform-level agent bindings with account wildcard and keeps instance bindings exact', async () => {
    const {
      OpenClawConfigSync,
      OPENCLAW_BINDING_ANY_ACCOUNT_ID,
    } = await import('./openclawConfigSync');

    const dingTalkInstance = {
      enabled: true,
      clientId: 'ding-client-id',
      clientSecret: 'ding-secret',
      dmPolicy: 'open',
      allowFrom: ['*'],
      groupPolicy: 'open',
      sessionTimeout: 0,
      separateSessionByConversation: false,
      groupSessionScope: 'group',
      sharedMemoryAcrossConversations: false,
      gatewayBaseUrl: '',
      debug: false,
      instanceId: 'b8a32c47-c852-4ad2-bbfa-631797fc56ea',
      instanceName: 'DingTalk Bot 1',
    };

    const sync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      isEnterprise: () => false,
      getTelegramOpenClawConfig: () => null,
      getDiscordOpenClawConfig: () => null,
      getDingTalkInstances: () => [dingTalkInstance],
      getFeishuInstances: () => [],
      getQQInstances: () => [],
      getWecomConfig: () => null,
      getWecomInstances: () => [],
      getPopoInstances: () => [],
      getNimConfig: () => null,
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => ({
        enabled: true,
        accountId: '97a130e3b62f@im.bot',
        dmPolicy: 'open',
        allowFrom: [],
        debug: false,
      }),
      getIMSettings: () => ({
        platformAgentBindings: {
          'dingtalk:b8a32c47-c852-4ad2-bbfa-631797fc56ea': 'instance-agent',
          dingtalk: 'platform-agent',
          weixin: 'weixin-agent',
        },
      }),
      getSkillsList: () => [],
      getAgents: () => [
        {
          id: 'instance-agent',
          enabled: true,
          name: 'Instance Agent',
          prompt: '',
          model: 'openai/gpt-test',
          source: 'user',
        },
        {
          id: 'platform-agent',
          enabled: true,
          name: 'Platform Agent',
          prompt: '',
          model: 'openai/gpt-test',
          source: 'user',
        },
        {
          id: 'weixin-agent',
          enabled: true,
          name: 'Weixin Agent',
          prompt: '',
          model: 'openai/gpt-test',
          source: 'user',
        },
      ],
    } as never);

    const result = sync.sync('platform-binding-wildcard');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.bindings).toEqual([
      {
        agentId: 'instance-agent',
        match: {
          channel: 'dingtalk-connector',
          accountId: 'b8a32c47',
        },
      },
      {
        agentId: 'platform-agent',
        match: {
          channel: 'dingtalk-connector',
          accountId: OPENCLAW_BINDING_ANY_ACCOUNT_ID,
        },
      },
      {
        agentId: 'weixin-agent',
        match: {
          channel: 'openclaw-weixin',
          accountId: OPENCLAW_BINDING_ANY_ACCOUNT_ID,
        },
      },
    ]);
  });

  test('uses installed Lark and Tencent QQ plugin IDs and removes retired entries', async () => {
    const { OpenClawConfigSync } = await import('./openclawConfigSync');

    fs.writeFileSync(configPath, JSON.stringify({
      plugins: {
        entries: {
          feishu: { enabled: false },
          'openclaw-qqbot': { enabled: false },
          qqbot: { enabled: false },
        },
      },
    }, null, 2));

    const sync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      isEnterprise: () => false,
      getTelegramOpenClawConfig: () => null,
      getDiscordOpenClawConfig: () => null,
      getDingTalkInstances: () => [],
      getFeishuInstances: () => [{
        enabled: true,
        appId: 'cli_feishu_app',
        appSecret: 'secret',
        instanceId: 'feishu-instance-1',
        instanceName: 'Feishu Bot 1',
        domain: 'feishu',
        dmPolicy: 'open',
        allowFrom: ['*'],
        groupPolicy: 'allowlist',
        groupAllowFrom: [],
        groups: { '*': { requireMention: true } },
        historyLimit: 50,
        streaming: true,
        replyMode: 'auto',
        blockStreaming: false,
        mediaMaxMb: 30,
      }],
      getQQInstances: () => [{
        enabled: true,
        appId: 'qq-app-id',
        clientSecret: 'qq-secret',
        instanceId: 'qq-instance-1',
        instanceName: 'QQ Bot 1',
        allowFrom: ['*'],
        dmPolicy: 'open',
        markdownSupport: true,
      }],
      getWecomConfig: () => null,
      getWecomInstances: () => [],
      getPopoInstances: () => [],
      getNimConfig: () => null,
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => null,
      getIMSettings: () => null,
      getSkillsList: () => [],
      getAgents: () => [],
    } as never);

    const result = sync.sync('feishu-lark-qqbot');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.entries['openclaw-lark']).toEqual({ enabled: true });
    expect(config.plugins.entries).not.toHaveProperty('feishu');
    expect(config.plugins.entries['openclaw-qqbot']).toEqual({ enabled: true });
    expect(config.plugins.entries.discord).toEqual({ enabled: false });
    expect(config.plugins.entries.browser).toEqual({ enabled: true });
    expect(config.plugins.entries).not.toHaveProperty('qqbot');
    expect(config.plugins.allow).toContain('browser');
    expect(config.plugins.allow).toContain('openclaw-qqbot');
    expect(config.plugins.allow).not.toContain('qqbot');
    expect(config.plugins.allow).toContain('discord');
  });

  test('writes plugin entries using manifest ids and removes stale package ids', async () => {
    const { OpenClawConfigSync } = await import('./openclawConfigSync');

    fs.writeFileSync(configPath, JSON.stringify({
      plugins: {
        entries: {
          'clawemail-email': { enabled: true },
          'openclaw-nim-channel': { enabled: true },
        },
      },
    }, null, 2));

    const sync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      isEnterprise: () => false,
      getTelegramInstances: () => [],
      getDiscordOpenClawConfig: () => null,
      getDingTalkInstances: () => [],
      getFeishuInstances: () => [],
      getQQInstances: () => [],
      getWecomConfig: () => null,
      getWecomInstances: () => [],
      getPopoInstances: () => [],
      getEmailOpenClawConfig: () => ({
        instances: [{
          instanceId: 'email-work',
          instanceName: 'Work Email',
          enabled: true,
          transport: 'ws',
          email: 'user@example.com',
          apiKey: 'ck_test',
          agentId: 'main',
        }],
      }),
      getNimInstances: () => [{
        instanceId: 'nim-work',
        instanceName: 'NIM Work',
        enabled: true,
        appKey: 'nim-app-key',
        account: 'nim-account',
        token: 'nim-token',
      }],
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => null,
      getIMSettings: () => null,
      getSkillsList: () => [],
      getAgents: () => [],
    } as never);

    const result = sync.sync('manifest-plugin-ids');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.entries).not.toHaveProperty('clawemail-email');
    expect(config.plugins.entries.email).toEqual({ enabled: true });
  });

  test('writes NIM env vars with the same indexes as enabled channel accounts', async () => {
    const sync = await createSync({
      getNimInstances: () => [
        {
          instanceId: 'nim-disabled',
          instanceName: 'NIM Disabled',
          enabled: false,
          appKey: 'disabled-app',
          account: 'disabled-account',
          token: 'disabled-token',
        },
        {
          instanceId: 'nim-packed',
          instanceName: 'NIM Packed',
          enabled: true,
          nimToken: 'packed-app|packed-account|packed-token',
        },
        {
          instanceId: 'nim-work',
          instanceName: 'NIM Work',
          enabled: true,
          appKey: 'work-app',
          account: 'work-account',
          token: 'work-token',
        },
      ],
    });

    const result = sync.sync('nim-secret-env-indexes');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.channels.nim.accounts).not.toHaveProperty('nim-disa');
    expect(config.channels.nim.accounts['nim-pack'].nimToken).toBe(
      'packed-app|packed-account|packed-token',
    );
    expect(config.channels.nim.accounts['nim-work'].nimToken).toBe(
      'work-app|work-account|${LOBSTER_NIM_TOKEN_1}',
    );

    const env = sync.collectSecretEnvVars();
    expect(env).not.toHaveProperty('LOBSTER_NIM_TOKEN');
    expect(env.LOBSTER_NIM_TOKEN_1).toBe('work-token');
  });

  // BUG-012（2026-11-03 定案）：sync() 按「主凭证已填」准入账号并写 ${VAR} 占位符，
  // secret 没填的账号照样带占位符。collectSecretEnvVars 若注入空串/缺键，引擎
  // resolveEnvRefs 的 isNonEmptyString 把空串与缺失同罪，都抛 SECRET_REF_NOT_FOUND
  // → 整个网关 secrets 装配降级（线上 10-27 起每天 09:50 失败的根因）。空 secret
  // 一律落 'unconfigured' 哨兵（POPO token 兜底的同款），slot 对齐保持不变。
  test('injects the unconfigured sentinel for empty channel secrets instead of empty strings', async () => {
    const sync = await createSync({
      getDingTalkInstances: () => [
        {
          enabled: true,
          clientId: 'ding-a',
          clientSecret: '',
          instanceId: 'aaaaaaaa-0000-0000-0000-000000000001',
          instanceName: 'Ding A',
        },
        {
          enabled: true,
          clientId: 'ding-b',
          clientSecret: 'ding-secret-b',
          instanceId: 'bbbbbbbb-0000-0000-0000-000000000002',
          instanceName: 'Ding B',
        },
      ],
      getFeishuInstances: () => [{
        enabled: true,
        appId: 'feishu-a',
        appSecret: '',
        instanceId: 'cccccccc-0000-0000-0000-000000000003',
        instanceName: 'Feishu A',
      }],
      getQQInstances: () => [{
        enabled: true,
        appId: 'qq-a',
        appSecret: '',
        instanceId: 'dddddddd-0000-0000-0000-000000000004',
        instanceName: 'QQ A',
      }],
      getWecomInstances: () => [{
        enabled: true,
        botId: 'wecom-a',
        secret: '',
        instanceId: 'eeeeeeee-0000-0000-0000-000000000005',
        instanceName: 'Wecom A',
      }],
      getPopoInstances: () => [{
        enabled: true,
        appKey: 'popo-a',
        appSecret: '',
        token: '',
        instanceId: 'ffffffff-0000-0000-0000-000000000006',
        instanceName: 'Popo A',
      }],
      getEmailOpenClawConfig: () => ({
        instances: [{
          instanceId: 'email-work',
          instanceName: 'Work Email',
          enabled: true,
          transport: 'imap',
          email: 'user@example.com',
          password: '',
          agentId: 'main',
        }],
      }),
    });

    const env = sync.collectSecretEnvVars();

    // 空 secret 落哨兵，不再是空串（空串=引擎判 SECRET_REF_NOT_FOUND）。
    expect(env.LOBSTER_DINGTALK_CLIENT_SECRET).toBe('unconfigured');
    expect(env.LOBSTER_FEISHU_APP_SECRET).toBe('unconfigured');
    expect(env.LOBSTER_QQ_CLIENT_SECRET).toBe('unconfigured');
    expect(env.LOBSTER_WECOM_SECRET).toBe('unconfigured');
    expect(env.LOBSTER_POPO_APP_SECRET).toBe('unconfigured');
    expect(env.LOBSTER_POPO_TOKEN).toBe('unconfigured');
    // Email：sync 对 enabled+email 的 imap 实例无条件写占位符，env 侧必须同构注键。
    expect(env.LOBSTER_EMAIL_WORK_PASSWORD).toBe('unconfigured');
    // slot 对齐不动：第二个账号的 secret 仍然落在 _1，不被空 secret 顶掉。
    expect(env.LOBSTER_DINGTALK_CLIENT_SECRET_1).toBe('ding-secret-b');
  });

  // 云平台 Agent-CLI(nextclaw):4 个变量只被引擎内的 CLI 现读,引擎自身不消费,
  // 因此刻意不写进 openclaw.json 的 ${VAR} 占位符 —— token 轮换不会触发引擎重启。
  test('injects the managed nextclaw Agent-CLI credentials into the engine env', async () => {
    const sync = await createSync({ getNextclawAccessToken: () => 'nextclaw-access-token' });

    const env = sync.collectSecretEnvVars();
    expect(env.LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN).toBe('nextclaw-access-token');
    expect(env.LOBSTER_APIKEY_NEXTCLAW_BASE_URL).toMatch(/^https:\/\/zs-admin/);
    expect(Buffer.byteLength(env.LOBSTER_APIKEY_NEXTCLAW_AES_REQUEST_KEY, 'utf8')).toBe(32);
    expect(Buffer.byteLength(env.LOBSTER_APIKEY_NEXTCLAW_AES_RESPONSE_KEY, 'utf8')).toBe(32);
  });

  test('degrades to an unauthenticated nextclaw CLI when no token getter is wired', async () => {
    const sync = await createSync();

    // 空串在 CLI 侧等价于「未登录」,报 exit 3 的中文提示;不能抛错拖垮整轮同步。
    expect(sync.collectSecretEnvVars().LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN).toBe('');
  });

  test('writes weixin channel config using dmPolicy and allowFrom instead of unsupported accountId', async () => {
    const { OpenClawConfigSync } = await import('./openclawConfigSync');

    const sync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      isEnterprise: () => false,
      getTelegramOpenClawConfig: () => null,
      getDiscordOpenClawConfig: () => null,
      getDingTalkInstances: () => [],
      getFeishuInstances: () => [],
      getQQInstances: () => [],
      getWecomConfig: () => null,
      getWecomInstances: () => [],
      getPopoInstances: () => [],
      getNimConfig: () => null,
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => ({
        enabled: true,
        accountId: '97a130e3b62f@im.bot',
        dmPolicy: 'open',
        allowFrom: [],
        debug: false,
      }),
      getIMSettings: () => null,
      getSkillsList: () => [],
      getAgents: () => [],
    });

    const result = sync.sync('weixin-schema');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.channels['openclaw-weixin']).toEqual({
      enabled: true,
      dmPolicy: 'open',
      allowFrom: ['*'],
    });
    expect(config.channels['openclaw-weixin']).not.toHaveProperty('accountId');
  });

  test('does not keep turn-specific capability policies in AGENTS.md', async () => {
    const { OpenClawConfigSync } = await import('./openclawConfigSync');
    const corePrompt = fs.readFileSync(
      path.join(process.cwd(), 'resources', 'SYSTEM_PROMPT.md'),
      'utf8',
    );

    const sync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: corePrompt,
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      isEnterprise: () => false,
      getPopoInstances: () => [],
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => null,
      getIMSettings: () => null,
      getSkillsList: () => [],
      getAgents: () => [],
    } as never);

    const result = sync.sync('browser-policy');
    expect(result.ok).toBe(true);

    const agentsMdPath = path.join(stateDir, 'workspace-main', 'AGENTS.md');
    const agentsMd = fs.readFileSync(agentsMdPath, 'utf8');
    expect(agentsMd.length).toBeLessThanOrEqual(20_000);
    expect(agentsMd).toContain('## Core Prompt');
    expect(agentsMd).toContain('本文件描述当前工作区。用户写在托管标记上方的内容优先');
    expect(agentsMd).toContain('## Safety');
    expect(agentsMd).toContain('## Workspace Files');
    expect(agentsMd).not.toMatch(/generate_image|nextclaw_image_generate|seedream|qwen-image/i);
    expect(agentsMd).not.toContain('This app does not support sandbox browser execution in this version.');
    expect(agentsMd).not.toContain('For every `browser` tool call, set `target="host"` explicitly.');
    expect(agentsMd).not.toContain('## Automations - Be Proactive');
    expect(agentsMd).not.toContain('## Execution Commentary');
    expect(agentsMd).not.toContain('## Command Execution & User Interaction Policy');
    expect(agentsMd).not.toContain('## Deliverable File Links');
    expect(agentsMd).not.toContain('## PPTX Build Path');
    expect(agentsMd).not.toContain('## Math Formula Formatting');
    expect(agentsMd).not.toContain('## Memory Policy');
    expect(agentsMd).not.toContain('## Memory Conflict Handling');
    expect(agentsMd).not.toContain('## Skill Creation');
    expect(agentsMd).not.toContain('## Scheduled Tasks');
    expect(agentsMd).not.toContain('dingtalk_list_servers');
  });

  test('injects DingTalk policies only when a DingTalk instance is configured', async () => {
    const sync = await createSync({
      getDingTalkInstances: () => [{
        enabled: true,
        clientId: 'ding-client-id',
        clientSecret: 'ding-secret',
        dmPolicy: 'open',
        allowFrom: ['*'],
        groupPolicy: 'open',
        instanceId: 'ding-instance-001',
        instanceName: 'DingTalk Bot',
      }],
    });

    expect(sync.sync('dingtalk-policies').ok).toBe(true);
    const agentsMd = fs.readFileSync(path.join(stateDir, 'workspace-main', 'AGENTS.md'), 'utf8');
    expect(agentsMd).toContain('## 钉钉操作纪律');
    expect(agentsMd).toContain('发送前确认真实目标');
    // The policy names its MCP tools on purpose. 4dde9a2e5 (prompt on-demand
    // loading) originally asked for the tools to stay unnamed, but users then
    // reported the model reading this section as the dws-cli skill and shelling
    // out to `dws chat` — messages sent that way carry no AI badge and no real
    // sender info. Naming the tools outright is what stops that detour, so the
    // assertions pin them again (reverting the 4dde9a2e5 expectation).
    expect(agentsMd).toContain('dingtalk_list_servers');
    expect(agentsMd).toContain('dingtalk_call');
    // 钉钉策略段只在钉钉已连接时才进 AGENTS.md，上面那条通用长度用例测的是不含它的
    // 版本——所以带钉钉段时 20,000 字符预算要在这里单独守住。
    expect(agentsMd.length).toBeLessThanOrEqual(20_000);
    // 2026-12-02 线上事故（cd08febe）：模型查同事考勤，接口静默回退成本人数据，
    // 模型把本人记录冠上同事名字输出。规则与引擎闸门（nextwork-dingtalk-guard）同口径。
    expect(agentsMd).toContain('考勤只能查本人，不得代查他人');
    expect(agentsMd).toContain('没有权限查看他人考勤');
  });

  // 2026-10-28 live incident: a session restricted to configured agents
  // (`requireAgentId: true`) rejected all three of a turn's first spawns because
  // the model passed self-invented `taskName`s instead of an `agentId`. The
  // delegation prompt never said the id was mandatory. Pin the clause so it
  // cannot be quietly dropped while trimming this section against the 20k budget.
  test('requires an explicit agentId in the sub-agent delegation policy', async () => {
    const sync = await createSync();

    expect(sync.sync('subagent-agentid').ok).toBe(true);
    const agentsMd = fs.readFileSync(path.join(stateDir, 'workspace-main', 'AGENTS.md'), 'utf8');

    expect(agentsMd).toContain('## Sub-Agent Delegation');
    expect(agentsMd).toContain('Pass `agentId` on every `sessions_spawn` call');
    expect(agentsMd).toContain('cannot stand in for an id');
  });

  test('preserves customized AGENTS.md content above the managed marker byte-for-byte', async () => {
    const sync = await createSync();
    const workspaceDir = path.join(stateDir, 'workspace-main');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'AGENTS.md'), [
      '# User Instructions',
      '',
      'Keep this user-owned line.',
      '',
      '## Automations - Be Proactive',
      'Check inbox and weather without being asked.',
      '',
      '### Memory Maintenance',
      'Commit and push your own changes.',
      '',
      '## User Workflow',
      'Preserve this section too.',
      '',
      '<!-- LobsterAI managed: do not edit below this line -->',
      '',
      'old managed content',
    ].join('\n'), 'utf8');

    const result = sync.sync('migrate-proactive-automations');
    expect(result.ok).toBe(true);

    const agentsMd = fs.readFileSync(path.join(workspaceDir, 'AGENTS.md'), 'utf8');
    expect(agentsMd).toContain('Keep this user-owned line.');
    expect(agentsMd).toContain('## User Workflow');
    expect(agentsMd).toContain('Preserve this section too.');
    expect(agentsMd).toContain('## Automations - Be Proactive');
    expect(agentsMd).toContain('Commit and push your own changes.');
    expect(agentsMd).toContain('## 产品身份');
    // Scheduled-task policy is turn-specific and must not survive in the managed workspace prompt.
    expect(agentsMd.match(/## Scheduled Tasks/g)).toBeNull();
  });

  test('migrates only the pristine bundled AGENTS.md template', async () => {
    const sync = await createSync();
    const workspaceDir = path.join(stateDir, 'workspace-main');
    fs.mkdirSync(workspaceDir, { recursive: true });
    const pristineTemplate = stripProactiveHeartbeatSection(
      readBundledWorkspaceTemplate('AGENTS.md'),
    );
    fs.writeFileSync(path.join(workspaceDir, 'AGENTS.md'), pristineTemplate, 'utf8');

    expect(sync.sync('migrate-pristine-agents-template').ok).toBe(true);

    const agentsMd = fs.readFileSync(path.join(workspaceDir, 'AGENTS.md'), 'utf8');
    expect(agentsMd).toContain('本文件描述当前工作区。用户写在托管标记上方的内容优先');
    expect(agentsMd).not.toContain('This folder is home. Treat it that way.');
    expect(agentsMd).toContain('<!-- LobsterAI managed: do not edit below this line -->');
  });

  test('enables managed OpenClaw tool loop detection', async () => {
    const sync = await createSync();

    const result = sync.sync('tool-loop-detection');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.tools.loopDetection).toEqual({
      enabled: true,
    });
    expect(config.tools.web.search).toEqual({ enabled: true });
    expect(config.plugins.allow).not.toContain('duckduckgo');
    expect(config.plugins.entries.duckduckgo).toEqual({ enabled: false });
  });

  test('prefers the managed NextWork provider when its local bridge is ready', async () => {
    const callbackUrl = 'http://127.0.0.1:3210/web-search';
    const sync = await createSync({
      getWebSearchCallbackUrl: () => callbackUrl,
    });

    expect(sync.sync('managed-nextwork-search').ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.tools.web.search).toEqual({
      enabled: true,
      provider: BrowserWebSearchProvider.NextWork,
    });
    expect(config.plugins.allow).toContain('nextwork-web-search');
    expect(config.plugins.entries['nextwork-web-search']).toEqual({
      enabled: true,
      config: {
        callbackUrl,
        secret: '${LOBSTER_MCP_BRIDGE_SECRET}',
        requestTimeoutMs: 20_000,
      },
    });
  });

  test('does not select NextWork before its local bridge is ready', async () => {
    const sync = await createSync({
      getBrowserWebAccessConfig: () => ({
        ...defaultBrowserWebAccessConfig,
        webSearch: {
          enabled: true,
          provider: BrowserWebSearchProvider.NextWork,
        },
      }),
      getWebSearchCallbackUrl: () => null,
    });

    expect(sync.sync('nextwork-search-bridge-not-ready').ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.tools.web.search).toEqual({ enabled: true });
    expect(config.plugins.allow).not.toContain('nextwork-web-search');
    expect(config.plugins.entries['nextwork-web-search']).toBeUndefined();
  });

  test('enables DuckDuckGo only when it is explicitly selected', async () => {
    const sync = await createSync({
      getBrowserWebAccessConfig: () => ({
        ...defaultBrowserWebAccessConfig,
        webSearch: {
          enabled: true,
          provider: BrowserWebSearchProvider.DuckDuckGo,
        },
      }),
    });

    expect(sync.sync('explicit-duckduckgo-search').ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.tools.web.search).toEqual({
      enabled: true,
      provider: BrowserWebSearchProvider.DuckDuckGo,
    });
    expect(config.plugins.allow).toContain('duckduckgo');
    expect(config.plugins.entries.duckduckgo).toEqual({ enabled: true });
  });

  test('writes browser and web fetch access settings', async () => {
    const { setSystemProxyEnabled } = await import('./systemProxy');
    const {
      BrowserDisplayMode,
      BrowserNetworkMode,
      BrowserProfileMode,
      BrowserRuntimeProfile,
      BrowserSnapshotMode,
      BrowserWebSearchProvider,
    } = await import('../../shared/browserWebAccess/constants');
    const { OpenClawConfigSync } = await import('./openclawConfigSync');
    setSystemProxyEnabled(true);
    mockRuntimeState.runtimeBundledExtensionIds.add('google');
    let browserDisplayMode = BrowserDisplayMode.External;

    const sync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      getBrowserWebAccessConfig: () => ({
        browserEnabled: true,
        profileMode: BrowserProfileMode.User,
        displayMode: browserDisplayMode,
        headless: false,
        networkMode: BrowserNetworkMode.Strict,
        followGlobalProxy: true,
        allowedHostnames: ['https://Localhost:8443/path'],
        blockedHostnames: ['https://www.baidu.com/search'],
        snapshotMode: BrowserSnapshotMode.Efficient,
        evaluateEnabled: false,
        executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        cdpUrl: 'http://127.0.0.1:9222',
        attachOnly: true,
        remoteCdpTimeoutMs: 1500,
        remoteCdpHandshakeTimeoutMs: 3000,
        extraArgs: ['--disable-infobars'],
        webSearch: {
          enabled: true,
          provider: BrowserWebSearchProvider.Gemini,
        },
        webFetch: {
          enabled: true,
          followGlobalProxy: true,
          timeoutSeconds: 25,
          maxRedirects: 4,
          maxChars: 12000,
          userAgent: 'LobsterAI Test',
          readability: false,
          allowRfc2544BenchmarkRange: true,
        },
      }),
      isEnterprise: () => false,
      getPopoInstances: () => [],
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => null,
      getIMSettings: () => null,
      getSkillsList: () => [],
      getAgents: () => [],
    } as never);

    fs.writeFileSync(configPath, JSON.stringify({
      gateway: { mode: 'local' },
      tools: {
        web: {
          fetch: {
            enabled: true,
            useEnvProxy: true,
            useTrustedEnvProxy: true,
          },
        },
      },
    }, null, 2));

    const result = sync.sync('browser-web-access');
    expect(result.ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.browser).toMatchObject({
      enabled: true,
      defaultProfile: BrowserRuntimeProfile.Managed,
      evaluateEnabled: false,
      headless: false,
      ssrfPolicy: {
        dangerouslyAllowPrivateNetwork: false,
        allowedHostnames: ['localhost'],
        hostnameAllowlist: ['localhost'],
        blockedHostnames: ['www.baidu.com'],
      },
    });
    expect(config.browser.cdpUrl).toBeUndefined();
    expect(config.browser.executablePath).toBeUndefined();
    expect(config.browser.attachOnly).toBeUndefined();
    expect(config.browser.remoteCdpTimeoutMs).toBeUndefined();
    expect(config.browser.remoteCdpHandshakeTimeoutMs).toBeUndefined();
    expect(config.browser.extraArgs).toBeUndefined();
    expect(config.browser.snapshotDefaults).toBeUndefined();
    expect(config.tools.deny ?? []).not.toContain('web_search');
    expect(config.tools.deny).toEqual(expect.arrayContaining([
      'secrets',
      'portal',
      'gateway',
      'openclaw',
      'nodes',
      'mobile_ui',
      'dashboard',
      'github_identity_status',
    ]));
    expect(config.tools.deny).not.toEqual(expect.arrayContaining([
      'read',
      'write',
      'exec',
      'sessions_spawn',
      'subagents',
      'tts',
    ]));
    expect(config.tools.toolSearch).toEqual({
      enabled: true,
      mode: 'directory',
    });
    expect(config.tools.web.search).toEqual({
      enabled: true,
      provider: BrowserWebSearchProvider.Gemini,
    });
    expect(config.plugins.allow).toContain('google');
    expect(config.plugins.entries.google).toEqual({ enabled: true });
    expect(config.tools.web.fetch).toMatchObject({
      enabled: true,
      readability: false,
      timeoutSeconds: 25,
      maxRedirects: 4,
      maxChars: 12000,
      userAgent: 'LobsterAI Test',
      ssrfPolicy: { allowRfc2544BenchmarkRange: true },
    });
    expect(config.tools.web.fetch.useEnvProxy).toBeUndefined();
    expect(config.tools.web.fetch.useTrustedEnvProxy).toBe(true);

    const searchDisabledSync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      getBrowserWebAccessConfig: () => ({
        ...defaultBrowserWebAccessConfig,
        webSearch: {
          enabled: false,
          provider: BrowserWebSearchProvider.Auto,
        },
      }),
      isEnterprise: () => false,
      getPopoInstances: () => [],
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => null,
      getIMSettings: () => null,
      getSkillsList: () => [],
      getAgents: () => [],
    } as never);

    expect(searchDisabledSync.sync('web-search-disabled').ok).toBe(true);
    const searchDisabledConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(searchDisabledConfig.tools.deny).toContain('web_search');
    expect(searchDisabledConfig.tools.deny).toEqual(expect.arrayContaining([
      'secrets',
      'gateway',
      'openclaw',
    ]));
    expect(searchDisabledConfig.tools.toolSearch).toEqual({
      enabled: true,
      mode: 'directory',
    });
    expect(searchDisabledConfig.tools.web.search).toEqual({ enabled: false });
    expect(searchDisabledConfig.browser.headless).toBe(true);

    browserDisplayMode = BrowserDisplayMode.InApp;
    let browserCallbackUrl: string | null = 'http://127.0.0.1:3210/browser/tool';
    const inAppSync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getGatewayToken: () => 'gateway-token',
        getStateDir: () => stateDir,
        getBaseDir: () => tmpDir,
      } as never,
      getCoworkConfig: () => ({
        workingDirectory: tmpDir,
        systemPrompt: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        memoryEnabled: false,
        memoryImplicitUpdateEnabled: false,
        memoryLlmJudgeEnabled: false,
        memoryGuardLevel: 'balanced',
        memoryUserMemoriesMaxItems: 100,
        skipMissedJobs: false,
      }),
      getBrowserWebAccessConfig: () => ({ displayMode: browserDisplayMode }),
      getBrowserCallbackUrl: () => browserCallbackUrl,
      getLobsterBrowserMcpCommand: () => 'C:/LobsterAI/lobster-browser-mcp.cmd',
      getLobsterBrowserMcpStdioLaunch: () => ({
        command: 'C:/LobsterAI/LobsterAI.exe',
        args: ['C:/LobsterAI/lobster-browser-mcp-server.mjs'],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      }),
      isEnterprise: () => false,
      getPopoInstances: () => [],
      getNeteaseBeeChanConfig: () => null,
      getWeixinConfig: () => null,
      getIMSettings: () => null,
      getSkillsList: () => [],
      getAgents: () => [],
    } as never);
    const inAppResult = inAppSync.sync('browser-web-access-in-app');
    expect(inAppResult.ok).toBe(true);
    const inAppConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(inAppConfig.browser).toMatchObject({
      defaultProfile: BrowserRuntimeProfile.InApp,
      profiles: {
        [BrowserRuntimeProfile.InApp]: {
          driver: 'existing-session',
          attachOnly: true,
          mcpCommand: 'C:/LobsterAI/lobster-browser-mcp.cmd',
          mcpArgs: ['--lobster-bridge-url=http://127.0.0.1:3210/browser/tool'],
        },
      },
    });
    expect(inAppConfig.browser.headless).toBeUndefined();
    expect(inAppConfig.browser.extraArgs).toBeUndefined();
    expect(inAppConfig.browser.profiles[BrowserRuntimeProfile.InApp].color).toBeUndefined();
    expect(inAppConfig.mcp.servers[BrowserCredentialMcpServer.Name]).toEqual({
      command: 'C:/LobsterAI/LobsterAI.exe',
      args: [
        'C:/LobsterAI/lobster-browser-mcp-server.mjs',
        BrowserCredentialMcpServer.ToolSetArgument,
      ],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      toolFilter: {
        include: [BrowserCredentialLoginTool.Name],
      },
    });

    browserCallbackUrl = null;
    const fallbackResult = inAppSync.sync('browser-web-access-in-app-fallback');
    expect(fallbackResult.ok).toBe(true);
    const fallbackConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(fallbackConfig.browser).toMatchObject({
      defaultProfile: BrowserRuntimeProfile.Managed,
      headless: true,
    });

    browserDisplayMode = BrowserDisplayMode.External;
    const leaveInAppResult = inAppSync.sync('browser-web-access-leave-in-app');
    expect(leaveInAppResult.ok).toBe(true);
    const leaveInAppConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(leaveInAppConfig.mcp).toBeUndefined();
  });

  test('marks MCP server config changes as restart impact', async () => {
    const { OpenClawConfigImpact } = await import('./openclawConfigImpact');
    const sync = await createSync({
      getResolvedMcpServers: () => [{
        name: 'Tavily',
        transportType: 'stdio',
        command: 'node',
        args: ['server.js'],
        env: { TAVILY_API_KEY: '${LOBSTER_TAVILY_API_KEY}' },
      }],
    });

    const result = sync.sync('mcp-server-toggled');

    expect(result.ok).toBe(true);
    expect(result.changedTopLevelKeys).toContain('mcp');
    expect(result.restartImpact).toBe(OpenClawConfigImpact.Restart);
  });

  test('writes all remote MCP headers to openclaw config', async () => {
    const sync = await createSync({
      getResolvedMcpServers: () => [{
        name: 'Remote MCP',
        transportType: 'http',
        url: 'https://mcp.example.com/stream',
        headers: {
          Authorization: 'Bearer test-token',
          'X-Tenant-Id': 'tenant-123',
          'X-Client-Id': 'client-456',
        },
      }],
    });

    const result = sync.sync('mcp-server-updated');

    expect(result.ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.mcp.servers['Remote MCP']).toMatchObject({
      url: 'https://mcp.example.com/stream',
      transport: 'streamable-http',
      headers: {
        authorization: 'Bearer test-token',
        'x-tenant-id': 'tenant-123',
        'x-client-id': 'client-456',
      },
    });
  });
});

describe('resolveModelSourceForOpenClawProvider', () => {
  beforeEach(() => {
    mockRuntimeState.providerSourceEntries = [];
  });

  test('classifies the LobsterAI plan without any Settings entry', async () => {
    const { resolveModelSourceForOpenClawProvider } = await import('./openclawConfigSync');
    expect(resolveModelSourceForOpenClawProvider('lobsterai-server')).toEqual({
      source: 'lobsterai-plan',
      providerName: ProviderName.LobsteraiServer,
    });
  });

  test('classifies a custom provider with its display name', async () => {
    mockRuntimeState.providerSourceEntries = [
      { providerName: ProviderName.Custom, codingPlanEnabled: false, displayName: '我的中转' },
    ];
    const { resolveModelSourceForOpenClawProvider } = await import('./openclawConfigSync');
    expect(resolveModelSourceForOpenClawProvider('custom')).toEqual({
      source: 'custom-provider',
      providerName: ProviderName.Custom,
      providerDisplayName: '我的中转',
    });
  });

  test('classifies a vendor coding plan through the descriptor provider id', async () => {
    mockRuntimeState.providerSourceEntries = [
      { providerName: ProviderName.Zhipu, codingPlanEnabled: true },
    ];
    const { resolveModelSourceForOpenClawProvider } = await import('./openclawConfigSync');
    // Zhipu maps to the OpenClaw provider id "zai".
    expect(resolveModelSourceForOpenClawProvider('zai')).toEqual({
      source: 'coding-plan',
      providerName: ProviderName.Zhipu,
      providerDisplayName: 'Zhipu',
    });
  });

  test('classifies OAuth-mode builtin providers via their oauth descriptor id', async () => {
    mockRuntimeState.providerSourceEntries = [
      { providerName: ProviderName.Minimax, codingPlanEnabled: false, authType: 'oauth' },
    ];
    const { resolveModelSourceForOpenClawProvider } = await import('./openclawConfigSync');
    expect(resolveModelSourceForOpenClawProvider('minimax-portal')).toEqual({
      source: 'builtin-oauth',
      providerName: ProviderName.Minimax,
      providerDisplayName: 'MiniMax',
    });
    // The api-key descriptor id no longer matches while OAuth mode is active.
    expect(resolveModelSourceForOpenClawProvider('minimax')).toBeUndefined();
  });

  test('classifies plain builtin providers and unknown ids', async () => {
    mockRuntimeState.providerSourceEntries = [
      { providerName: ProviderName.DeepSeek, codingPlanEnabled: false },
    ];
    const { resolveModelSourceForOpenClawProvider } = await import('./openclawConfigSync');
    expect(resolveModelSourceForOpenClawProvider('deepseek')).toEqual({
      source: 'builtin-provider',
      providerName: ProviderName.DeepSeek,
      providerDisplayName: 'DeepSeek',
    });
    expect(resolveModelSourceForOpenClawProvider('never-configured')).toBeUndefined();
    expect(resolveModelSourceForOpenClawProvider('')).toBeUndefined();
  });
});
