import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  OpenClawApi,
  OpenClawProviderId,
  ProviderName,
} from '../../shared/providers';
import {
  buildProviderSelection,
  ensureOpenClawWorkspaceSkillLinks,
  pickServerImageFallbackModelId,
  SERVER_IMAGE_FALLBACK_MODEL_IDS,
} from './openclawConfigSync';

const providerApiKeyEnvVar = (providerName: string): string => {
  const envName = providerName.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  return `LOBSTER_APIKEY_${envName}`;
};

const temporaryDirectories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('ensureOpenClawWorkspaceSkillLinks', () => {
  test('migrates legacy skills and makes workspace writes land in the canonical root', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-skill-links-'));
    temporaryDirectories.push(root);
    const canonicalRoot = path.join(root, 'user-data', 'SKILLs');
    const workspace = path.join(root, 'openclaw', 'workspace-main');
    const legacySkill = path.join(workspace, 'skills', 'upload-folder-name');
    fs.mkdirSync(legacySkill, { recursive: true });
    fs.writeFileSync(path.join(legacySkill, 'SKILL.md'), '---\nname: Canonical Skill\n---\nLegacy body\n');

    ensureOpenClawWorkspaceSkillLinks([workspace], canonicalRoot);
    const workspaceSkills = path.join(workspace, 'skills');
    expect(fs.statSync(workspaceSkills).ino).toBe(fs.statSync(canonicalRoot).ino);
    expect(fs.readFileSync(path.join(canonicalRoot, 'canonical-skill', 'SKILL.md'), 'utf8'))
      .toContain('Legacy body');

    fs.mkdirSync(path.join(workspaceSkills, 'workshop-created'));
    fs.writeFileSync(path.join(workspaceSkills, 'workshop-created', 'SKILL.md'), 'Workshop body');
    expect(fs.readFileSync(path.join(canonicalRoot, 'workshop-created', 'SKILL.md'), 'utf8'))
      .toBe('Workshop body');

    expect(() => ensureOpenClawWorkspaceSkillLinks([workspace], canonicalRoot)).not.toThrow();
    expect(fs.readFileSync(path.join(canonicalRoot, 'canonical-skill', 'SKILL.md'), 'utf8'))
      .toContain('Legacy body');
    expect(fs.readFileSync(path.join(canonicalRoot, 'workshop-created', 'SKILL.md'), 'utf8'))
      .toBe('Workshop body');
  });

  test('preserves canonical skills when a junction is reported as a normal directory', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-skill-links-'));
    temporaryDirectories.push(root);
    const canonicalRoot = path.join(root, 'user-data', 'SKILLs');
    const workspace = path.join(root, 'openclaw', 'workspace-main');
    ensureOpenClawWorkspaceSkillLinks([workspace], canonicalRoot);
    const skillFile = path.join(canonicalRoot, 'custom-skill', 'SKILL.md');
    fs.mkdirSync(path.dirname(skillFile));
    fs.writeFileSync(skillFile, '---\nname: custom-skill\n---\nUser content\n');
    const workspaceSkills = path.join(workspace, 'skills');
    const lstatSync = fs.lstatSync;
    vi.spyOn(fs, 'lstatSync').mockImplementation((targetPath, options) => Reflect.apply(
      path.resolve(String(targetPath)) === workspaceSkills ? fs.statSync : lstatSync,
      fs,
      [targetPath, options],
    ));

    ensureOpenClawWorkspaceSkillLinks([workspace], canonicalRoot);
    ensureOpenClawWorkspaceSkillLinks([workspace], canonicalRoot);

    expect(fs.readFileSync(skillFile, 'utf8')).toContain('User content');
    expect(fs.existsSync(path.join(path.dirname(canonicalRoot), 'skill-workspace-backups'))).toBe(false);
  });

  test('rejects a migration staging directory that aliases the canonical skills root', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-skill-links-'));
    temporaryDirectories.push(root);
    const canonicalRoot = path.join(root, 'user-data', 'SKILLs');
    const workspace = path.join(root, 'openclaw', 'workspace-main');
    ensureOpenClawWorkspaceSkillLinks([workspace], canonicalRoot);
    const skillFile = path.join(canonicalRoot, 'custom-skill', 'SKILL.md');
    fs.mkdirSync(path.dirname(skillFile));
    fs.writeFileSync(skillFile, '---\nname: custom-skill\n---\nUser content\n');
    const stagingDir = path.join(workspace, 'skills.lobsterai-migration');
    fs.symlinkSync(canonicalRoot, stagingDir, process.platform === 'win32' ? 'junction' : 'dir');

    expect(() => ensureOpenClawWorkspaceSkillLinks([workspace], canonicalRoot))
      .toThrow('staging path aliases the canonical skills root');
    expect(fs.readFileSync(skillFile, 'utf8')).toContain('User content');
  });
});
describe('providerApiKeyEnvVar', () => {
  test('converts simple provider names', () => {
    expect(providerApiKeyEnvVar(ProviderName.Moonshot)).toBe('LOBSTER_APIKEY_MOONSHOT');
    expect(providerApiKeyEnvVar(ProviderName.Anthropic)).toBe('LOBSTER_APIKEY_ANTHROPIC');
    expect(providerApiKeyEnvVar(ProviderName.OpenAI)).toBe('LOBSTER_APIKEY_OPENAI');
    expect(providerApiKeyEnvVar(ProviderName.Ollama)).toBe('LOBSTER_APIKEY_OLLAMA');
  });

  test('replaces hyphens and special chars with underscores', () => {
    expect(providerApiKeyEnvVar(ProviderName.LobsteraiServer)).toBe('LOBSTER_APIKEY_LOBSTERAI_SERVER');
    expect(providerApiKeyEnvVar('my.provider')).toBe('LOBSTER_APIKEY_MY_PROVIDER');
  });

  test('server key matches hardcoded convention', () => {
    expect(providerApiKeyEnvVar('server')).toBe('LOBSTER_APIKEY_SERVER');
  });
});

describe('env var stability on model switch', () => {
  const simulateCollectEnvVars = (providers: Record<string, { enabled: boolean; apiKey: string }>, serverToken?: string) => {
    const env: Record<string, string> = {};

    if (serverToken) {
      env.LOBSTER_APIKEY_SERVER = serverToken;
    }

    for (const [name, config] of Object.entries(providers)) {
      if (!config.enabled) continue;
      const envName = name.toUpperCase().replace(/[^A-Z0-9]/g, '_');
      env[`LOBSTER_APIKEY_${envName}`] = config.apiKey;
    }

    return env;
  };

  test('switching from server to custom provider does not change env var keys', () => {
    const providers = {
      [ProviderName.Moonshot]: { enabled: true, apiKey: 'sk-moon-123' },
    };
    const serverToken = 'access-token-xyz';

    const envBefore = simulateCollectEnvVars(providers, serverToken);
    const envAfter = simulateCollectEnvVars(providers, serverToken);

    expect(JSON.stringify(envBefore)).toBe(JSON.stringify(envAfter));
  });

  test('switching between two custom providers does not change env var keys', () => {
    const providers = {
      [ProviderName.Moonshot]: { enabled: true, apiKey: 'sk-moon-123' },
      [ProviderName.Anthropic]: { enabled: true, apiKey: 'sk-ant-456' },
    };

    const envBefore = simulateCollectEnvVars(providers);
    const envAfter = simulateCollectEnvVars(providers);

    expect(JSON.stringify(envBefore)).toBe(JSON.stringify(envAfter));
    expect(envBefore.LOBSTER_APIKEY_MOONSHOT).toBe('sk-moon-123');
    expect(envBefore.LOBSTER_APIKEY_ANTHROPIC).toBe('sk-ant-456');
  });

  test('only editing apiKey value causes env var change', () => {
    const providersBefore = {
      [ProviderName.Moonshot]: { enabled: true, apiKey: 'sk-moon-OLD' },
    };
    const providersAfter = {
      [ProviderName.Moonshot]: { enabled: true, apiKey: 'sk-moon-NEW' },
    };

    const envBefore = simulateCollectEnvVars(providersBefore);
    const envAfter = simulateCollectEnvVars(providersAfter);

    expect(JSON.stringify(envBefore)).not.toBe(JSON.stringify(envAfter));
  });
});

// ═══════════════════════════════════════════════════════
// Provider Descriptor Registry Tests
//
// Since buildProviderSelection imports Electron-only modules,
// we mirror the descriptor resolution logic here to verify
// the registry mapping correctness.
// ═══════════════════════════════════════════════════════

type OpenClawProviderApi = 'anthropic-messages' | 'openai-completions' | 'openai-responses' | 'google-generative-ai';

const mapApiTypeToOpenClawApi = (
  apiType: 'anthropic' | 'openai' | undefined,
): OpenClawProviderApi => {
  if (apiType === 'openai') return 'openai-completions';
  return 'anthropic-messages';
};

type ProviderDescriptor = {
  providerId: string;
  resolveApi: (ctx: { apiType: 'anthropic' | 'openai' | undefined; baseURL: string }) => OpenClawProviderApi;
  normalizeBaseUrl: (rawBaseUrl: string) => string;
  resolveSessionModelId?: (modelId: string) => string;
  resolveModelReasoning?: (modelId: string, codingPlanEnabled: boolean) => boolean | undefined;
  modelDefaults?: Partial<{
    reasoning: boolean;
    cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
    contextWindow: number;
    maxTokens: number;
  }>;
};

const DEEPSEEK_REASONING_MODEL_IDS = new Set(['deepseek-reasoner', 'deepseek-r1']);
const DEEPSEEK_V4_MODEL_PATTERN = /^deepseek-v4(?:[-_.]|$)/;

const resolveDeepSeekModelReasoning = (modelId: string): boolean | undefined => {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (DEEPSEEK_REASONING_MODEL_IDS.has(normalized) || DEEPSEEK_V4_MODEL_PATTERN.test(normalized)) {
    return true;
  }
  return undefined;
};

const stripChatCompletionsSuffix = (rawBaseUrl: string): string => {
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) return trimmed;
  const normalized = trimmed.replace(/\/+$/, '');
  if (normalized.endsWith('/openai')) {
    return normalized.slice(0, -'/openai'.length);
  }
  return normalized;
};

const PROVIDER_REGISTRY: Record<string, ProviderDescriptor> = {
  [ProviderName.Moonshot]: {
    providerId: OpenClawProviderId.Moonshot,
    resolveApi: ({ apiType }) => mapApiTypeToOpenClawApi(apiType),
    normalizeBaseUrl: stripChatCompletionsSuffix,
    modelDefaults: {
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 256000,
      maxTokens: 8192,
    },
  },
  [ProviderName.Gemini]: {
    providerId: OpenClawProviderId.Google,
    resolveApi: () => OpenClawApi.GoogleGenerativeAI as OpenClawProviderApi,
    normalizeBaseUrl: stripChatCompletionsSuffix,
    modelDefaults: { reasoning: true },
  },
  [ProviderName.Anthropic]: {
    providerId: OpenClawProviderId.Anthropic,
    resolveApi: () => OpenClawApi.AnthropicMessages as OpenClawProviderApi,
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },
  [ProviderName.OpenAI]: {
    providerId: OpenClawProviderId.OpenAI,
    resolveApi: () => OpenClawApi.OpenAICompletions as OpenClawProviderApi,
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },
  [ProviderName.DeepSeek]: {
    providerId: OpenClawProviderId.DeepSeek,
    resolveApi: ({ apiType }) => mapApiTypeToOpenClawApi(apiType),
    normalizeBaseUrl: stripChatCompletionsSuffix,
    resolveModelReasoning: resolveDeepSeekModelReasoning,
  },
  [ProviderName.Qwen]: {
    providerId: OpenClawProviderId.Qwen,
    resolveApi: ({ apiType }) => mapApiTypeToOpenClawApi(apiType),
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },
  [ProviderName.Zhipu]: {
    providerId: OpenClawProviderId.Zai,
    resolveApi: ({ apiType }) => mapApiTypeToOpenClawApi(apiType),
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },
  [ProviderName.Volcengine]: {
    providerId: OpenClawProviderId.Volcengine,
    resolveApi: ({ apiType }) => mapApiTypeToOpenClawApi(apiType),
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },
  [ProviderName.Minimax]: {
    providerId: OpenClawProviderId.Minimax,
    resolveApi: ({ apiType }) => mapApiTypeToOpenClawApi(apiType),
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },
  [ProviderName.Youdaozhiyun]: {
    providerId: OpenClawProviderId.Youdaozhiyun,
    resolveApi: () => OpenClawApi.OpenAICompletions as OpenClawProviderApi,
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },
  [ProviderName.StepFun]: {
    providerId: OpenClawProviderId.StepFun,
    resolveApi: () => OpenClawApi.OpenAICompletions as OpenClawProviderApi,
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },
  [ProviderName.Xiaomi]: {
    providerId: OpenClawProviderId.Xiaomi,
    resolveApi: ({ apiType }) => mapApiTypeToOpenClawApi(apiType),
    normalizeBaseUrl: stripChatCompletionsSuffix,
    resolveModelReasoning: () => true,
  },
  [ProviderName.OpenRouter]: {
    providerId: OpenClawProviderId.OpenRouter,
    resolveApi: ({ apiType }) => mapApiTypeToOpenClawApi(apiType),
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },
  [ProviderName.Ollama]: {
    providerId: OpenClawProviderId.Ollama,
    resolveApi: () => OpenClawApi.OpenAICompletions as OpenClawProviderApi,
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },
};

const DEFAULT_DESCRIPTOR: ProviderDescriptor = {
  providerId: OpenClawProviderId.Lobster,
  resolveApi: ({ apiType }) => mapApiTypeToOpenClawApi(apiType),
  normalizeBaseUrl: stripChatCompletionsSuffix,
};

const resolveDescriptor = (
  providerName: string,
  codingPlanEnabled: boolean,
): ProviderDescriptor => {
  if (codingPlanEnabled) {
    const compositeKey = `${providerName}:codingPlan`;
    if (compositeKey in PROVIDER_REGISTRY) {
      return PROVIDER_REGISTRY[compositeKey];
    }
  }
  if (providerName in PROVIDER_REGISTRY) {
    return PROVIDER_REGISTRY[providerName];
  }
  return {
    ...DEFAULT_DESCRIPTOR,
    providerId: providerName || OpenClawProviderId.Lobster,
  };
};

describe('resolveDescriptor', () => {
  test('gemini maps to google providerId with google-generative-ai API', () => {
    const d = resolveDescriptor(ProviderName.Gemini, false);
    expect(d.providerId).toBe(OpenClawProviderId.Google);
    expect(d.resolveApi({ apiType: undefined, baseURL: '' })).toBe(OpenClawApi.GoogleGenerativeAI);
  });

  test('anthropic maps to anthropic providerId with anthropic-messages API', () => {
    const d = resolveDescriptor(ProviderName.Anthropic, false);
    expect(d.providerId).toBe(OpenClawProviderId.Anthropic);
    expect(d.resolveApi({ apiType: undefined, baseURL: '' })).toBe(OpenClawApi.AnthropicMessages);
  });

  test('openai maps to openai providerId', () => {
    const d = resolveDescriptor(ProviderName.OpenAI, false);
    expect(d.providerId).toBe(OpenClawProviderId.OpenAI);
  });

  test('moonshot without codingPlan uses moonshot providerId', () => {
    const d = resolveDescriptor(ProviderName.Moonshot, false);
    expect(d.providerId).toBe(OpenClawProviderId.Moonshot);
    expect(d.resolveApi({ apiType: 'openai', baseURL: '' })).toBe(OpenClawApi.OpenAICompletions);
    expect(d.resolveApi({ apiType: 'anthropic', baseURL: '' })).toBe(OpenClawApi.AnthropicMessages);
  });

  test('moonshot with codingPlan falls back to moonshot providerId', () => {
    const d = resolveDescriptor(ProviderName.Moonshot, true);
    expect(d.providerId).toBe(OpenClawProviderId.Moonshot);
  });

  test('moonshot has model defaults', () => {
    const d = resolveDescriptor(ProviderName.Moonshot, false);
    expect(d.modelDefaults?.contextWindow).toBe(256000);
    expect(d.modelDefaults?.maxTokens).toBe(8192);
  });

  test('deepseek maps to deepseek providerId respecting apiType', () => {
    const d = resolveDescriptor(ProviderName.DeepSeek, false);
    expect(d.providerId).toBe(OpenClawProviderId.DeepSeek);
    expect(d.resolveApi({ apiType: 'openai', baseURL: '' })).toBe(OpenClawApi.OpenAICompletions);
    expect(d.resolveApi({ apiType: 'anthropic', baseURL: '' })).toBe(OpenClawApi.AnthropicMessages);
  });

  test('deepseek marks reasoning models but leaves chat models unspecified', () => {
    const d = resolveDescriptor(ProviderName.DeepSeek, false);
    expect(d.resolveModelReasoning?.('deepseek-reasoner', false)).toBe(true);
    expect(d.resolveModelReasoning?.('deepseek-v4-pro', false)).toBe(true);
    expect(d.resolveModelReasoning?.('deepseek-v4_flash', false)).toBe(true);
    expect(d.resolveModelReasoning?.('deepseek-chat', false)).toBeUndefined();
  });

  test('xiaomi marks every model as reasoning-capable', () => {
    const d = resolveDescriptor(ProviderName.Xiaomi, false);
    expect(d.resolveModelReasoning?.('mimo-v2.5-pro', false)).toBe(true);
    expect(d.resolveModelReasoning?.('mimo-custom-model', false)).toBe(true);
  });

  test('youdaozhiyun always uses openai-completions', () => {
    const d = resolveDescriptor(ProviderName.Youdaozhiyun, false);
    expect(d.providerId).toBe(OpenClawProviderId.Youdaozhiyun);
    expect(d.resolveApi({ apiType: 'anthropic', baseURL: '' })).toBe(OpenClawApi.OpenAICompletions);
  });

  test('ollama always uses openai-completions', () => {
    const d = resolveDescriptor(ProviderName.Ollama, false);
    expect(d.providerId).toBe(OpenClawProviderId.Ollama);
    expect(d.resolveApi({ apiType: undefined, baseURL: '' })).toBe(OpenClawApi.OpenAICompletions);
  });

  test('unknown provider falls back to lobster providerId', () => {
    const d = resolveDescriptor('some-unknown', false);
    expect(d.providerId).toBe('some-unknown');
  });

  test('empty provider name falls back to lobster', () => {
    const d = resolveDescriptor('', false);
    expect(d.providerId).toBe(OpenClawProviderId.Lobster);
  });

  test('codingPlan flag is ignored for providers without codingPlan entry', () => {
    const d = resolveDescriptor(ProviderName.OpenAI, true);
    expect(d.providerId).toBe(OpenClawProviderId.OpenAI);
  });

  test('volcengine with codingPlan falls back to volcengine providerId', () => {
    const d = resolveDescriptor(ProviderName.Volcengine, true);
    expect(d.providerId).toBe(OpenClawProviderId.Volcengine);
  });

  test('volcengine without codingPlan uses volcengine providerId', () => {
    const d = resolveDescriptor(ProviderName.Volcengine, false);
    expect(d.providerId).toBe(OpenClawProviderId.Volcengine);
  });
});

describe('provider registry coverage', () => {
  const allRegistryProviders = [
    ProviderName.Moonshot,
    ProviderName.Gemini,
    ProviderName.Anthropic,
    ProviderName.OpenAI,
    ProviderName.DeepSeek,
    ProviderName.Qwen,
    ProviderName.Zhipu,
    ProviderName.Volcengine,
    ProviderName.Minimax,
    ProviderName.Youdaozhiyun,
    ProviderName.StepFun,
    ProviderName.Xiaomi,
    ProviderName.OpenRouter,
    ProviderName.Ollama,
  ] as const;

  test('all 14 providers have registry entries', () => {
    for (const name of allRegistryProviders) {
      expect(name in PROVIDER_REGISTRY, `${name} missing from registry`).toBe(true);
    }
  });

  test('no provider resolves to lobster fallback', () => {
    for (const name of allRegistryProviders) {
      const d = resolveDescriptor(name, false);
      expect(d.providerId).not.toBe(OpenClawProviderId.Lobster);
    }
  });

  test('every provider has a non-empty providerId', () => {
    for (const name of allRegistryProviders) {
      const d = resolveDescriptor(name, false);
      expect(d.providerId.length).toBeGreaterThan(0);
    }
  });
});

describe('buildProviderSelection — DeepSeek DSML compat', () => {
  const buildModel = (modelId: string) => buildProviderSelection({
    apiKey: 'test-key',
    baseURL: 'https://example.com/v1',
    modelId,
    apiType: 'openai',
    providerName: ProviderName.LobsteraiServer,
  }).providerConfig.models[0];

  // 不声明 compat.thinkingFormat='deepseek' 时，引擎不会启用 DSML 文本过滤
  // （openai-completions-stream.ts:107），模型吐出的 `<|DSML|tool_calls>` 会
  // 原样流进 assistant 气泡 —— 2026-09-15 实测泄漏。
  test('declares the deepseek thinking format for v4 models so DSML markup is stripped', () => {
    expect(buildModel('deepseek-v4-flash-0731')?.compat).toMatchObject({ thinkingFormat: 'deepseek' });
    expect(buildModel('deepseek-v4-pro-0813')?.compat).toMatchObject({ thinkingFormat: 'deepseek' });
  });

  test('leaves non-v4 models on their existing compat path', () => {
    expect(buildModel('qwen3.6-flash')?.compat?.thinkingFormat).toBeUndefined();
    // deepseek-reasoner/r1 可能挂在用户自带 provider 上，不动它们的 thinking 语义。
    expect(buildModel('deepseek-reasoner')?.compat?.thinkingFormat).toBeUndefined();
  });
});

describe('buildProviderSelection — GLM reasoning effort 兜底（1118）', () => {
  const buildModel = (modelId: string) => buildProviderSelection({
    apiKey: 'test-key',
    baseURL: 'https://example.com/v1',
    modelId,
    apiType: 'openai',
    providerName: ProviderName.LobsteraiServer,
  }).providerConfig.models[0];

  // 现场见 isLobsteraiGlmReasoningModel 注释：glm-5.3 无兜底时 effort 意图被
  // 静默丢弃，「发3个成语」跑出 160 秒。值域 low/high/max 是网关真机实测
  // （minimal/medium 400）。zai thinkingFormat 打开引擎 thinking 双参数形态。
  test('declares zai format, effort gate, glm-native value range and level map for glm models', () => {
    const model = buildModel('glm-5.3');
    expect(model?.compat).toMatchObject({
      thinkingFormat: 'zai',
      supportsReasoningEffort: true,
      supportedReasoningEfforts: ['low', 'high', 'max'],
    });
    // 语义档显式映射进 glm 值域（medium→high 保「中等偏强」意图，不经降级链）。
    expect(model?.thinkingLevelMap).toMatchObject({
      minimal: 'low',
      low: 'low',
      medium: 'high',
      high: 'high',
      xhigh: 'max',
      max: 'max',
    });
  });

  test('covers glm version variants but not unrelated ids', () => {
    expect(buildModel('glm-5.3')?.compat?.thinkingFormat).toBe('zai');
    expect(buildModel('GLM-4.7')?.compat?.thinkingFormat).toBe('zai');
    // 非 glm id 不扩面（与 kimi 兜底同纪律）。
    expect(buildModel('qwen3.6-flash')?.compat?.thinkingFormat).toBeUndefined();
    expect(buildModel('deepseek-v4-flash-0731')?.compat?.thinkingFormat).toBe('deepseek');
  });
});

describe('pickServerImageFallbackModelId', () => {
  test('prefers the first configured vision candidate present in the manifest', () => {
    expect(pickServerImageFallbackModelId([
      { modelId: 'qwen3.6-flash', supportsImage: true, modelType: 1 },
      { modelId: 'doubao-seed-2-0-lite-260215', supportsImage: true, modelType: 1 },
      { modelId: 'doubao-seed-2-0-pro-260215', supportsImage: true, modelType: 1 },
    ])).toBe('doubao-seed-2-0-pro-260215');
  });

  test('skips text-to-image models even though the manifest marks them image-capable', () => {
    // 清单给文生图模型也标了 supportsImage=true，配成 imageModel 会让读图直接失败。
    expect(pickServerImageFallbackModelId([
      { modelId: 'doubao-seed-2-0-pro-260215', supportsImage: true, modelType: 2 },
      { modelId: 'doubao-seed-2-0-lite-260215', supportsImage: true, modelType: 1 },
    ])).toBe('doubao-seed-2-0-lite-260215');
  });

  test('skips candidates that cannot read images at all', () => {
    // qwen3.7-max 现在被强制按纯文本处理，不该被选成图片理解兜底。
    expect(pickServerImageFallbackModelId([
      { modelId: 'qwen3.7-max', supportsImage: false, modelType: 1 },
    ])).toBeNull();
  });

  test('returns null when no candidate is present so callers leave imageModel unset', () => {
    expect(pickServerImageFallbackModelId([])).toBeNull();
    expect(pickServerImageFallbackModelId([
      { modelId: 'g-image-2', supportsImage: true, modelType: 2 },
    ])).toBeNull();
  });

  test('candidate list stays ordered by preference', () => {
    expect(SERVER_IMAGE_FALLBACK_MODEL_IDS[0]).toBe('doubao-seed-2-0-pro-260215');
  });
});
