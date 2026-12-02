import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { OpenClawEnginePhase } from '../../shared/openclawEngine/constants';

vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    getPath: () => process.cwd(),
    isPackaged: false,
  },
}));
vi.mock('./openclawLocalExtensions', () => ({
  syncLocalOpenClawExtensionsIntoRuntime: () => ({ copied: [] }),
  cleanupStaleThirdPartyPluginsFromBundledDir: () => [],
  listLocalOpenClawExtensionIds: () => [],
  ensureThirdPartyPluginPeerLinks: () => [],
  healThirdPartyPluginSdkSubpaths: () => [],
  healBrokenThirdPartyExtensionDirs: () => [],
}));

// Capture the spawn env so the first-boot vs restart prewarm split (刀3) is
// testable without creating a real child process.
const spawnCalls: Array<{ env: NodeJS.ProcessEnv }> = [];
vi.mock('./openclawGatewayProcess', () => ({
  spawnOpenClawGatewayProcess: (options: { env: NodeJS.ProcessEnv }) => {
    spawnCalls.push({ env: options.env });
    return makeChild();
  },
  stopOpenClawGatewayProcess: async () => undefined,
}));
// doStartGateway's env build also touches these module helpers; stub them so
// no real electron/python paths are resolved.
vi.mock('./coworkUtil', () => ({
  appendSkillNodeLibsToEnv: () => undefined,
  ensureElectronNodeShim: () => null,
  getElectronNodeRuntimePath: () => '/fake/electron.exe',
  getSkillsRoot: () => '/fake/skills',
}));
vi.mock('./pythonRuntime', () => ({
  appendPythonRuntimeToEnv: () => undefined,
}));
// startGateway 的 env 构造会调 injectDwsBinDirToPath（dws PATH 注入）；mock 掉保证
// 测试封闭——真实实现会 existsSync 探测 userData、必要时 spawnSync 探 PATH 上的 dws。
vi.mock('./dingtalkDwsInstall', () => ({
  injectDwsBinDirToPath: () => undefined,
  injectDwsGuardIdentityToEnv: () => undefined,
}));

import { OpenClawEngineManager, type OpenClawEngineStatus } from './openclawEngineManager';

const makeChild = () => Object.assign(new EventEmitter(), {
  pid: 4242,
  exitCode: null,
  signalCode: null,
  kill: vi.fn(() => true),
});

interface SupervisorInternals {
  gatewayProcess: unknown;
  gatewayGeneration: number;
  waitForGatewayReady: () => Promise<boolean>;
  isGatewayStartupReady: () => Promise<boolean>;
  isGatewayLive: () => Promise<boolean>;
  ensureReady: () => Promise<OpenClawEngineStatus>;
  maybeRecoverInstallerResources: () => Promise<void>;
  ensureBareEntryFiles: () => void;
  resolveOpenClawEntry: () => string;
  ensureGatewayToken: () => string;
  resolveGatewayPort: () => Promise<number>;
  writeGatewayPort: (port: number) => void;
  ensureConfigFile: () => void;
  cleanupStaleGatewayLocksSafely: () => void;
  attachGatewayProcessLogs: () => void;
  attachGatewayExitHandlers: () => void;
  shouldSkipChannelStartup: () => boolean;
  ensureDir: (dir: string) => void;
  resolveRuntimeMetadata: () => { root: string; version: string };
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
    gatewayRestartTimer: null,
    gatewayRestartWait: null,
    gatewayRestartAttempt: 0,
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

describe('刀3: startup model prewarm skip is first-spawn only', () => {
  test('first spawn (gatewayGeneration 0) sets OPENCLAW_SKIP_STARTUP_MODEL_PREWARM', async () => {
    const { manager, internals } = makeSpawnSupervisor();
    internals.gatewayGeneration = 0; // pre-spawn value: first spawn of the session

    await manager.startGateway('bootstrap:first-boot');

    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0].env.OPENCLAW_SKIP_STARTUP_MODEL_PREWARM).toBe('1');
    // gatewayGeneration increments after the spawn.
    expect(internals.gatewayGeneration).toBe(1);
  });

  test('mid-session restart spawn omits the prewarm skip flag', async () => {
    const { manager, internals } = makeSpawnSupervisor();
    internals.gatewayGeneration = 1; // a previous spawn existed

    await manager.startGateway('restart:config-sync:server-models-restored');

    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0].env.OPENCLAW_SKIP_STARTUP_MODEL_PREWARM).toBeUndefined();
    expect(internals.gatewayGeneration).toBe(2);
  });
});

describe('gateway skill environment', () => {

  test('routes skills through the central root and disables bundled auto-discovery', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-engine-env-'));
    const { manager } = makeSpawnSupervisor(stateDir);

    try {
      await manager.startGateway('bootstrap:first-boot');

      expect(spawnCalls).toHaveLength(1);
      expect(spawnCalls[0].env.SKILLS_ROOT).toBe('/fake/skills');
      expect(spawnCalls[0].env.LOBSTERAI_SKILLS_ON_DEMAND).toBe('1');
      expect(spawnCalls[0].env.OPENCLAW_BUNDLED_SKILLS_DIR).toBe(
        path.join(stateDir, 'disabled-bundled-skills'),
      );
      expect(fs.readdirSync(path.join(stateDir, 'disabled-bundled-skills'))).toEqual([]);
      expect(spawnCalls[0].env.OPENCLAW_BUNDLED_SKILLS_DIR).not.toBe(
        path.join('/runtime', 'skills'),
      );
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  });
});
