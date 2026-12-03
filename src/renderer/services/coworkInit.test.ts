import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { store } from '../store';
import { setConfig } from '../store/slices/coworkSlice';
import { coworkService } from './cowork';

type CoworkServiceInternals = {
  initialized: boolean;
  setupStreamListeners: () => void;
  setupOpenClawEngineListeners: () => void;
};

const internals = coworkService as unknown as CoworkServiceInternals;

beforeEach(() => {
  vi.useFakeTimers();
  coworkService.destroy();
  vi.spyOn(internals, 'setupStreamListeners').mockImplementation(() => undefined);
  vi.spyOn(internals, 'setupOpenClawEngineListeners').mockImplementation(() => undefined);
});

afterEach(() => {
  coworkService.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test('initialization settles after isolated IPC rejection and timeout', async () => {
  vi.spyOn(coworkService, 'loadConfig').mockRejectedValue(new Error('config unavailable'));
  vi.spyOn(coworkService, 'loadSessions').mockImplementation(
    () => new Promise<void>(() => undefined),
  );
  vi.spyOn(coworkService, 'loadOpenClawEngineStatus').mockResolvedValue(null);

  const initialization = coworkService.init();
  await vi.advanceTimersByTimeAsync(12_001);

  await expect(initialization).resolves.toBeUndefined();
  expect(internals.initialized).toBe(true);
});

type ConfigState = { workingDirectory: string };
const readConfig = (): ConfigState => (store.getState() as unknown as { cowork: { config: ConfigState } }).cowork.config;
const setConfigWorkingDirectory = (workingDirectory: string): void => {
  store.dispatch(setConfig({ ...(store.getState() as unknown as { cowork: { config: object } }).cowork.config, workingDirectory } as never));
};

beforeEach(() => {
  setConfigWorkingDirectory('');
});

test('ensureConfigLoaded reloads the config that the one-shot init failed to load', async () => {
  // 2026-11-27 本机现场：init 的 loadConfig 被超时闸拦掉，配置从没进 redux，
  // 首页显示「未选择文件夹」。库里、IPC、首页显示其实都是好的。
  vi.spyOn(coworkService, 'loadConfig').mockImplementation(async () => {
    setConfigWorkingDirectory('C:\\Users\\tester\\NextWork\\project');
  });

  await coworkService.ensureConfigLoaded();

  expect(readConfig().workingDirectory).toBe('C:\\Users\\tester\\NextWork\\project');
});

test('ensureConfigLoaded is a no-op once the config is in the store', async () => {
  setConfigWorkingDirectory('C:\\Users\\tester\\NextWork\\project');
  const loadConfig = vi.spyOn(coworkService, 'loadConfig');

  await coworkService.ensureConfigLoaded();

  expect(loadConfig).not.toHaveBeenCalled();
});

test('ensureConfigLoaded collapses concurrent calls into one load', async () => {
  let release!: () => void;
  const loadConfig = vi.spyOn(coworkService, 'loadConfig').mockImplementation(
    () => new Promise<void>(resolve => { release = resolve; }),
  );

  const first = coworkService.ensureConfigLoaded();
  const second = coworkService.ensureConfigLoaded();
  release();
  await Promise.all([first, second]);

  expect(loadConfig).toHaveBeenCalledTimes(1);
});

test('ensureConfigLoaded swallows a failed reload so the next trigger can retry', async () => {
  vi.spyOn(coworkService, 'loadConfig').mockRejectedValueOnce(new Error('main process busy'));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  await expect(coworkService.ensureConfigLoaded()).resolves.toBeUndefined();
  expect(readConfig().workingDirectory).toBe('');
  // 在途标记必须清掉，否则下一次触发会被永远挂在上一个失败的 Promise 上。
  vi.spyOn(coworkService, 'loadConfig').mockResolvedValue(undefined);
  const retry = coworkService.ensureConfigLoaded();
  await expect(retry).resolves.toBeUndefined();
});

describe('loadConfig isolation', () => {
  const stubElectron = (value: unknown): void => {
    (globalThis as { window?: unknown }).window = { electron: value };
  };

  beforeEach(() => {
    setConfigWorkingDirectory('');
    delete (globalThis as { window?: unknown }).window;
  });

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  test('still loads the cowork config when the session-policy IPC rejects', async () => {
    // 会话策略取不到不该连累 cowork 配置：后者决定首页默认工作目录。
    stubElectron({
      cowork: {
        getConfig: vi.fn().mockResolvedValue({
          success: true,
          config: { workingDirectory: 'C:\\Users\\tester\\NextWork\\project' },
        }),
      },
      openclaw: {
        sessionPolicy: {
          get: vi.fn().mockRejectedValue(new Error('gateway not ready')),
        },
      },
    });

    await coworkService.loadConfig();

    expect(readConfig().workingDirectory).toBe('C:\\Users\\tester\\NextWork\\project');
    expect(
      (store.getState() as unknown as { cowork: { config: { openClawSessionPolicy: unknown } } })
        .cowork.config.openClawSessionPolicy,
    ).toEqual({ keepAlive: '30d' });
  });

  test('still loads the cowork config when the session-policy bridge is missing', async () => {
    // 旧 main 进程没有这个桥（主进程不热更）：可选链已经兜住，这里锁住不回归。
    stubElectron({
      cowork: {
        getConfig: vi.fn().mockResolvedValue({
          success: true,
          config: { workingDirectory: 'C:\\Users\\tester\\NextWork\\project' },
        }),
      },
    });

    await coworkService.loadConfig();

    expect(readConfig().workingDirectory).toBe('C:\\Users\\tester\\NextWork\\project');
  });
});
