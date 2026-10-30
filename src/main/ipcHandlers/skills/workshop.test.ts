import { beforeEach, describe, expect, test, vi } from 'vitest';

const { registeredHandlers } = vi.hoisted(() => ({
  registeredHandlers: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      registeredHandlers.set(channel, handler);
    }),
  },
}));

import { SkillWorkshopIpcChannel, type SkillWorkshopSettings } from '../../../shared/skills/workshop';
import { registerSkillWorkshopHandlers, type SkillWorkshopHandlerDeps } from './workshop';

type SetSettingsHandler = (
  event: unknown,
  patch: Partial<SkillWorkshopSettings>,
) => Promise<{ success: boolean; data?: SkillWorkshopSettings; error?: string }>;

function makeDeps(overrides: Partial<SkillWorkshopHandlerDeps> = {}) {
  let settings: SkillWorkshopSettings = {
    autonomousEnabled: false,
    scanIntervalDays: 7,
  };
  const deps = {
    getOpenClawRuntimeAdapter: () => null,
    getSettings: () => settings,
    saveSettings: vi.fn((patch: Partial<SkillWorkshopSettings>) => {
      settings = { ...settings, ...patch };
    }),
    resolveSessionKey: () => null,
    syncOpenClawConfig: vi.fn(async () => ({ success: true, changed: true })),
    ...overrides,
  } satisfies SkillWorkshopHandlerDeps;
  return { deps, getSettings: () => settings };
}

function getSetSettingsHandler(): SetSettingsHandler {
  const handler = registeredHandlers.get(SkillWorkshopIpcChannel.SetSettings);
  if (!handler) throw new Error('SetSettings handler was not registered');
  return handler as SetSettingsHandler;
}

describe('skillWorkshop:setSettings', () => {
  beforeEach(() => {
    registeredHandlers.clear();
  });

  /**
   * 2026-10-28 回归：`skills.workshop.autonomous.*` 在引擎 reload 表里是 `hot`
   * （`config-reload-plan.ts` → `reconcile-skill-review-jobs`）。这里若传
   * `restartGatewayIfRunning: true`，它会在 `_syncOpenClawConfigImpl` 里**单独**
   * 令 `needsHardRestart=true`，于是有活跃轮次时就 defer + 5 分钟硬超时 SIGTERM，
   * 掐掉正在跑的对话（2026-10-26 现场）。断言不许再传这个 flag。
   */
  test('不向 syncOpenClawConfig 传 restartGatewayIfRunning（hot 段不许攒硬重启）', async () => {
    const { deps } = makeDeps();
    registerSkillWorkshopHandlers(deps);

    await getSetSettingsHandler()({}, { autonomousEnabled: true });

    expect(deps.syncOpenClawConfig).toHaveBeenCalledTimes(1);
    const options = (deps.syncOpenClawConfig as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(options).toEqual({ reason: 'skill-workshop-settings' });
    expect(options).not.toHaveProperty('restartGatewayIfRunning');
  });

  test('本地设置先落盘，同步成功后回读最新值', async () => {
    const { deps, getSettings } = makeDeps();
    registerSkillWorkshopHandlers(deps);

    const result = await getSetSettingsHandler()({}, { autonomousEnabled: true, scanIntervalDays: 3 });

    expect(deps.saveSettings).toHaveBeenCalledWith({
      autonomousEnabled: true,
      scanIntervalDays: 3,
    });
    expect(result.success).toBe(true);
    expect(result.data).toEqual(getSettings());
    expect(result.data).toEqual({ autonomousEnabled: true, scanIntervalDays: 3 });
  });

  test('同步失败不回滚本地设置（本地是权威值，回滚会让开关自己弹回去）', async () => {
    const { deps } = makeDeps({
      syncOpenClawConfig: vi.fn(async () => {
        throw new Error('gateway down');
      }),
    });
    registerSkillWorkshopHandlers(deps);

    const result = await getSetSettingsHandler()({}, { autonomousEnabled: true });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ autonomousEnabled: true, scanIntervalDays: 7 });
  });

  test('本地保存抛错时返回失败，且不去碰引擎', async () => {
    const { deps } = makeDeps({
      saveSettings: vi.fn(() => {
        throw new Error('disk full');
      }),
    });
    registerSkillWorkshopHandlers(deps);

    const result = await getSetSettingsHandler()({}, { autonomousEnabled: true });

    expect(result.success).toBe(false);
    expect(result.error).toBe('disk full');
    expect(deps.syncOpenClawConfig).not.toHaveBeenCalled();
  });
});
