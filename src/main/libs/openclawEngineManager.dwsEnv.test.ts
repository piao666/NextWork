import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { OpenClawEnginePhase } from '../../shared/openclawEngine/constants';

// dws PATH 注入的回归测试（2026-11-10 macOS 客户机事故）：startGateway 构造的网关
// 进程 env 必须把 userData/dws-tools/node_modules/.bin 前置进 PATH——引擎 exec 跑
// `dws …` 继承的是这份 env，漏注就表现为「连接成功、exec 报 command not found」。

let userDataDir = '';

vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    // userData 指向每个用例自建的临时目录，injectDwsBinDirToPath 从这里推导
    // dws-tools bin 目录（existsSync 命中才会注入）。
    getPath: (name: string) => (name === 'userData' ? userDataDir : process.cwd()),
    isPackaged: false,
  },
}));
vi.mock('./openclawLocalExtensions', () => ({
  syncLocalOpenClawExtensionsIntoRuntime: () => ({ copied: [] }),
  cleanupStaleThirdPartyPluginsFromBundledDir: () => [],
  listLocalOpenClawExtensionIds: () => [],
  ensureThirdPartyPluginPeerLinks: () => [],
  healThirdPartyExtensionSdkSubpaths: () => [],
  healBrokenThirdPartyExtensionDirs: () => [],
}));

const spawnCalls: Array<{ env: NodeJS.ProcessEnv }> = [];
vi.mock('./openclawGatewayProcess', () => ({
  spawnOpenClawGatewayProcess: (options: { env: NodeJS.ProcessEnv }) => {
    spawnCalls.push({ env: options.env });
    return makeChild();
  },
  stopOpenClawGatewayProcess: async () => undefined,
}));
vi.mock('./coworkUtil', () => ({
  appendSkillNodeLibsToEnv: () => undefined,
  ensureElectronNodeShim: () => null,
  ensureWindowsHideScript: () => null,
  getElectronNodeRuntimePath: () => '/fake/electron.exe',
  getSkillsRoot: () => '/fake/skills',
}));
vi.mock('./coworkLogger', () => ({
  coworkLog: () => undefined,
}));
vi.mock('./pythonRuntime', () => ({
  appendPythonRuntimeToEnv: () => undefined,
}));
// dingtalkDwsInstall 的授权窗/清理依赖只在 auth 流程用，与本测试无关，mock 掉。
vi.mock('./authWindowPlaceholder', () => ({
  loadAuthUrlWithPlaceholder: () => Promise.resolve(),
}));
vi.mock('./dingtalkAuthWindow', () => ({
  attachDingtalkAuthCloseButton: () => {},
  dingtalkAuthWebPreferences: () => ({}),
  registerDingtalkAuthCloseChannel: () => {},
}));
vi.mock('./removeDirTreeSafely', () => ({
  removeDirTreeSafelyAsync: async () => {},
}));

// 真实 dingtalkDwsInstall 参与测试（只走 injectDwsBinDirToPath 的「已装好」分支，
// 不触发安装/探测分支）。
import { OpenClawEngineManager } from './openclawEngineManager';

const makeChild = () => Object.assign(new EventEmitter(), {
  pid: 4242,
  exitCode: null,
  signalCode: null,
  kill: vi.fn(() => true),
});

interface SupervisorInternals {
  gatewayProcess: unknown;
  gatewayGeneration: number;
}

function makeSpawnSupervisor(stateDir = '/fake/state') {
  const manager = Object.assign(Object.create(OpenClawEngineManager.prototype), {
    status: { phase: OpenClawEnginePhase.NotInstalled, version: null, canRetry: false },
    desiredVersion: '2026.8.1',
    gatewayProcess: null,
    gatewayRecentOutput: new WeakMap(),
    gatewayGenerationByProcess: new WeakMap(),
    gatewayFailureByProcess: new WeakMap(),
    expectedGatewayExits: new WeakSet(),
    gatewayLifecycleGeneration: 0,
    shutdownRequested: false,
    gatewayPort: null,
    gatewaySpawnedAt: null,
    lastGatewayReadyAt: null,
    startGatewayPromise: null,
    stopGatewayPromise: null,
    restartGatewayPromise: null,
    gatewaySelfRestartNotedAt: null,
    secretEnvVars: {},
    stateDir,
    baseDir: '/fake/openclaw',
    logsDir: '/fake/openclaw/logs',
    resolveRuntimeMetadata: () => ({ root: '/runtime', version: '2026.8.1' }),
    cleanupStaleGatewayLocksSafely: vi.fn(),
    ensureReady: vi.fn(async () => ({
      phase: OpenClawEnginePhase.Ready,
      version: '2026.8.1',
      canRetry: false,
    })),
    maybeRecoverInstallerResources: vi.fn(async () => undefined),
    ensureBareEntryFiles: vi.fn(),
    resolveOpenClawEntry: vi.fn(() => '/runtime/dist/openclaw.mjs'),
    ensureGatewayToken: vi.fn(() => 'token'),
    resolveGatewayPort: vi.fn(async () => 18789),
    writeGatewayPort: vi.fn(),
    ensureConfigFile: vi.fn(),
    attachGatewayProcessLogs: vi.fn(),
    attachGatewayExitHandlers: vi.fn(),
    shouldSkipChannelStartup: vi.fn(() => false),
    ensureDir: vi.fn(),
    waitForGatewayReady: vi.fn(async () => true),
    isGatewayStartupReady: vi.fn(async () => true),
    isGatewayLive: vi.fn(async () => true),
  }) as unknown as OpenClawEngineManager;
  const internals = manager as unknown as SupervisorInternals;
  return { manager, internals };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  spawnCalls.length = 0;
});

describe('B 轨 dws PATH 注入（startGateway 网关 env）', () => {
  test('dws 已装（userData/dws-tools/.bin 存在）→ bin 目录前置进网关 env PATH', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dws-env-'));
    userDataDir = tmp;
    const binDir = path.join(tmp, 'dws-tools', 'node_modules', '.bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(binDir, 'dws'), '#!/usr/bin/env node\n', 'utf8');

    const { manager, internals } = makeSpawnSupervisor();
    internals.gatewayGeneration = 1;

    try {
      await manager.startGateway('restart:config-sync:dingtalk-mcp-connected');

      expect(spawnCalls).toHaveLength(1);
      const pathValue = spawnCalls[0].env.PATH || spawnCalls[0].env.Path || '';
      const entries = pathValue.split(path.delimiter);
      expect(entries).toContain(binDir);
      // 必须在最前：exec 找 dws 时优先命中产品内置版（keychain/DPAPI 新版存储）。
      expect(entries[0]).toBe(binDir);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('注入不覆盖已有 PATH 段（node shim 等仍保留在 PATH 上）', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dws-env-'));
    userDataDir = tmp;
    const binDir = path.join(tmp, 'dws-tools', 'node_modules', '.bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(binDir, 'dws'), '#!/usr/bin/env node\n', 'utf8');

    const { manager } = makeSpawnSupervisor();

    try {
      await manager.startGateway('bootstrap:first-boot');

      expect(spawnCalls).toHaveLength(1);
      const entries = (spawnCalls[0].env.PATH || '').split(path.delimiter);
      expect(entries[0]).toBe(binDir);
      // 原有 PATH（进程 env 继承段）不能被丢掉——dws bin 脚本靠后段的 node shim 起。
      expect(entries.length).toBeGreaterThan(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
