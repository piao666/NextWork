import { ApiFormat, ProviderName } from '@shared/providers';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  defaultConfig,
  getCustomProviderDefaultName,
  getProviderDisplayName,
  isCustomProvider,
  ShortcutAction,
} from './config';

test('isCustomProvider: custom_0 is custom', () => {
  expect(isCustomProvider('custom_0')).toBe(true);
});

test('isCustomProvider: custom_1 is custom', () => {
  expect(isCustomProvider('custom_1')).toBe(true);
});

test('isCustomProvider: custom_99 is custom', () => {
  expect(isCustomProvider('custom_99')).toBe(true);
});

test('isCustomProvider: openai is not custom', () => {
  expect(isCustomProvider('openai')).toBe(false);
});

test('isCustomProvider: deepseek is not custom', () => {
  expect(isCustomProvider('deepseek')).toBe(false);
});

test('isCustomProvider: empty string is not custom', () => {
  expect(isCustomProvider('')).toBe(false);
});

test('isCustomProvider: "custom" without underscore is not custom', () => {
  expect(isCustomProvider('custom')).toBe(false);
});

test('getCustomProviderDefaultName: custom_0 -> Custom0', () => {
  expect(getCustomProviderDefaultName('custom_0')).toBe('Custom0');
});

test('getCustomProviderDefaultName: custom_1 -> Custom1', () => {
  expect(getCustomProviderDefaultName('custom_1')).toBe('Custom1');
});

test('getCustomProviderDefaultName: custom_42 -> Custom42', () => {
  expect(getCustomProviderDefaultName('custom_42')).toBe('Custom42');
});

test('getProviderDisplayName: built-in provider capitalizes first letter', () => {
  expect(getProviderDisplayName('openai')).toBe('OpenAI');
});

test('getProviderDisplayName: built-in provider with no config', () => {
  expect(getProviderDisplayName('deepseek')).toBe('DeepSeek');
});

test('getProviderDisplayName: custom provider without config uses default name', () => {
  expect(getProviderDisplayName('custom_0')).toBe('Custom0');
});

test('getProviderDisplayName: custom provider with empty displayName uses default', () => {
  expect(getProviderDisplayName('custom_0', { displayName: '' })).toBe('Custom0');
});

test('getProviderDisplayName: custom provider with displayName uses it', () => {
  expect(getProviderDisplayName('custom_0', { displayName: 'My GPT' })).toBe('My GPT');
});

test('getProviderDisplayName: custom provider with undefined displayName uses default', () => {
  expect(getProviderDisplayName('custom_2', { displayName: undefined })).toBe('Custom2');
});

test('defaultConfig uses OpenAI-compatible DeepSeek defaults', () => {
  expect(defaultConfig.api.baseUrl).toBe('https://api.deepseek.com');
  expect(defaultConfig.providers?.[ProviderName.DeepSeek]?.apiFormat).toBe(ApiFormat.OpenAI);
  expect(defaultConfig.providers?.[ProviderName.Xiaomi]?.apiFormat).toBe(ApiFormat.OpenAI);
});

test('defaultConfig enables usage analytics by default', () => {
  expect(defaultConfig.usageAnalyticsEnabled).toBe(true);
});

test('defaultConfig gives DeepSeek V4 models 1M context', () => {
  expect(defaultConfig.providers?.[ProviderName.DeepSeek]?.models?.slice(0, 2)).toEqual([
    { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', supportsImage: false, supportsThinking: true, contextWindow: 1_000_000 },
    { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', supportsImage: false, supportsThinking: true, contextWindow: 1_000_000 },
  ]);
});

test('defaultConfig puts Kimi K3 first for Moonshot', () => {
  expect(defaultConfig.providers?.[ProviderName.Moonshot]?.models?.[0]).toEqual({
    id: 'kimi-k3',
    name: 'Kimi K3',
    supportsImage: true,
    supportsVideo: true,
    supportsThinking: true,
    contextWindow: 1_048_576,
    maxTokens: 1_048_576,
  });
});

test('defaultConfig limits Xiaomi models to V2.5 with 1M context', () => {
  expect(defaultConfig.providers?.[ProviderName.Xiaomi]?.models).toEqual([
    { id: 'mimo-v2.5-pro', name: 'MiMo V2.5 Pro', supportsImage: false, supportsThinking: true, contextWindow: 1_000_000 },
    { id: 'mimo-v2.5', name: 'MiMo V2.5', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
  ]);
});

test('defaultConfig puts MiniMax M3 first with 1M context', () => {
  expect(defaultConfig.providers?.[ProviderName.Minimax]?.models?.[0]).toMatchObject({
    id: 'MiniMax-M3',
    name: 'MiniMax M3',
    contextWindow: 1_000_000,
  });
});

test('defaultConfig leaves agent shortcuts unset', () => {
  expect(defaultConfig.shortcuts?.[ShortcutAction.PreviousAgent]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.NextAgent]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.ShowCurrentAgentTasks]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask1]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask2]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask3]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask4]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask5]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask6]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask7]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask8]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask9]).toBe('');
});

/**
 * 默认 testMode 也听主进程注入的身份（config.ts 的 resolveDefaultTestMode）。
 * 它只在「持久化配置读不到 / 读晚了」时才轮到，所以判错是静默的 ——
 * 2026-10-13 那条链路（test 包打生产域名 → 401 → 强制登出 → 定时任务没凭证）
 * 的起点就在这儿。`defaultConfig` 在模块加载时求值，每个用例都要重新 import。
 */
describe('defaultConfig.app.testMode 跟随注入的环境身份', () => {
  const setInjectedAppProfile = (appProfile: string | undefined): void => {
    // `globalThis.window` 的真实类型是 `Window & typeof globalThis`（其 electron 是完整
    // 的 IElectronAPI），这里只需要能塞一个 appProfile 进去，用 unknown 中转。
    const global = globalThis as unknown as { window?: { electron?: Record<string, unknown> } };
    global.window = global.window ?? {};
    if (appProfile === undefined) {
      delete global.window.electron;
      return;
    }
    global.window.electron = { ...global.window.electron, appProfile };
  };

  const loadDefaultTestMode = async (injectedAppProfile: string | undefined) => {
    setInjectedAppProfile(injectedAppProfile);
    vi.resetModules();
    const module = await import('./config');
    return module.defaultConfig.app.testMode;
  };

  afterEach(() => {
    vi.resetModules();
    setInjectedAppProfile(undefined);
  });

  test('注入 test 身份 → 默认 testMode 为 true', async () => {
    delete process.env.NEXTWORK_API_ENV;
    expect(await loadDefaultTestMode('test')).toBe(true);
  });

  test('注入 prod 身份 → 默认 testMode 为 false', async () => {
    delete process.env.NEXTWORK_API_ENV;
    expect(await loadDefaultTestMode('prod')).toBe(false);
  });
});
