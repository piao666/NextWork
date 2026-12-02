// 2026-12-01（诊断包 d7c4f5da，「生成一个 pdf 周报」空等 7 分钟后报
// coworkErrorGatewayConnectTimeout）：一个已经在跑的网关，事件循环被占满时
// /startupz 与 /healthz 探针必然超时。doStartGateway 原先把这种「探针失败」
// 当成「进程还没启动完」：waitForGatewayReady 空等 300s → SIGTERM 健康进程 →
// 重启，期间所有 startGateway 调用方（发消息、配置热投递）挂在同一个 promise 上。
//
// 钉住：
//  - 曾 ready + 近期有输出 + 连续失败未超豁免窗口 → 直接认 running，不等待、不杀；
//  - **就绪很久之后才被饿**（本案现场：就绪 8.5 分钟后）同样命中 —— 第一版把锚点
//    设计成「上一次探针成功」，而探针只在 startGateway 里跑、空闲时没人探，这个
//    最常见的现场反而不命中；现改为「连续失败的起点」；
//  - 反例各走回旧路径（等待/杀/重启）：从未 ready（冷启动）、无近期输出（静默
//    卡死）、连续失败超过豁免窗口（永久卡死但仍在打日志 —— 本次改动唯一放松的
//    地方，由安全阀兜住）、进程已退出、新 fork 的进程尚未就绪。
//
// 说明：openclawEngineManager.restart.test.ts 整套在 HEAD 上就是红的（夹具没给
// process.resourcesPath 赋值），所以这里另起文件、照 prewarmEnv.test.ts 的夹具写。
import { EventEmitter } from 'node:events';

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
const spawned: unknown[] = [];
vi.mock('./openclawGatewayProcess', () => ({
  spawnOpenClawGatewayProcess: () => {
    spawned.push('spawn');
    return makeChild();
  },
  stopOpenClawGatewayProcess: async () => undefined,
}));
vi.mock('./coworkUtil', () => ({
  appendSkillNodeLibsToEnv: () => undefined,
  ensureElectronNodeShim: () => null,
  getElectronNodeRuntimePath: () => '/fake/electron.exe',
  getSkillsRoot: () => '/fake/skills',
}));
vi.mock('./pythonRuntime', () => ({
  appendPythonRuntimeToEnv: () => undefined,
}));
vi.mock('./dingtalkDwsInstall', () => ({
  injectDwsBinDirToPath: () => undefined,
  injectDwsGuardIdentityToEnv: () => undefined,
}));

import { OpenClawEngineManager, type OpenClawEngineStatus } from './openclawEngineManager';

/** 连续失败的豁免窗口（与 GATEWAY_BOOT_TIMEOUT_MS 同值，300s）；「近期有输出」90s。 */
const PROBE_GRACE_MS = 300_000;
const OUTPUT_FRESH_MS = 90_000;

const makeChild = () => Object.assign(new EventEmitter(), {
  pid: 4242,
  exitCode: null as number | null,
  signalCode: null as NodeJS.Signals | null,
  kill: vi.fn(() => true),
});

interface SupervisorInternals {
  gatewayProcess: unknown;
  gatewayLastOutputAt: WeakMap<object, number>;
  lastGatewayReadyAt: number | null;
  gatewayProbeFailingSince: number | null;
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
  stopGatewayProcess: (child: unknown) => Promise<void>;
  isGatewayRunningButUnresponsive: () => boolean;
}

function makeSupervisor() {
  const manager = Object.assign(Object.create(OpenClawEngineManager.prototype), {
    status: { phase: OpenClawEnginePhase.Running, version: '2026.8.1', canRetry: false },
    desiredVersion: '2026.8.1',
    gatewayProcess: null,
    gatewayRecentOutput: new WeakMap(),
    gatewayLastOutputAt: new WeakMap(),
    gatewayGenerationByProcess: new WeakMap(),
    gatewayFailureByProcess: new WeakMap(),
    expectedGatewayExits: new WeakSet(),
    gatewayRestartTimer: null,
    gatewayRestartWait: null,
    gatewayRestartAttempt: 0,
    gatewayLifecycleGeneration: 0,
    shutdownRequested: false,
    gatewayPort: 18789,
    gatewaySpawnedAt: null,
    gatewaySelfRestartNotedAt: null,
    lastGatewayReadyAt: null,
    gatewayProbeFailingSince: null,
    gatewayLastStruggleAt: null,
    startGatewayPromise: null,
    stopGatewayPromise: null,
    restartGatewayPromise: null,
    secretEnvVars: {},
    stateDir: '/fake/state',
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
    waitForGatewayReady: vi.fn(async () => false),
    isGatewayStartupReady: vi.fn(async () => false),
    isGatewayLive: vi.fn(async () => false),
    stopGatewayProcess: vi.fn(async () => undefined),
  }) as unknown as OpenClawEngineManager;
  const internals = manager as unknown as SupervisorInternals;
  const child = makeChild();
  internals.gatewayProcess = child;
  return { manager, internals, child };
}

/** 让当前进程成为「就绪过 readyAgoMs、最近一次输出在 outputAgoMs 前」的在跑网关。 */
function markAsRunningGateway(
  internals: SupervisorInternals,
  child: unknown,
  options: { readyAgoMs?: number; outputAgoMs?: number } = {},
): void {
  const now = Date.now();
  internals.lastGatewayReadyAt = now - (options.readyAgoMs ?? 8_500_000);
  internals.gatewayLastOutputAt.set(child as object, now - (options.outputAgoMs ?? 2_000));
  internals.gatewayProbeFailingSince = null;
}

/**
 * 旧路径的完整形态（夹具里等待恒返回 false）：existing 分支等一次 → 杀掉旧进程
 * → 重新 fork → 新进程再等一次 → 新进程也没就绪、同样被杀 → Error。
 * 反例必须原样走完这条链，少一步都算旧行为被改了。
 */
const expectLegacyWaitKillRespawnPath = (internals: SupervisorInternals, oldChild: unknown): void => {
  expect(internals.waitForGatewayReady).toHaveBeenCalledTimes(2);
  expect(internals.stopGatewayProcess).toHaveBeenCalledTimes(2);
  expect(vi.mocked(internals.stopGatewayProcess).mock.calls[0]?.[0]).toBe(oldChild);
  expect(spawned).toHaveLength(1);
};

/** 新路径的完整形态：不等待、不杀、不重启，进程原样保留。 */
const expectExemptRunningPath = (
  status: OpenClawEngineStatus,
  internals: SupervisorInternals,
  child: unknown,
): void => {
  expect(status.phase).toBe(OpenClawEnginePhase.Running);
  expect(internals.waitForGatewayReady).not.toHaveBeenCalled();
  expect(internals.stopGatewayProcess).not.toHaveBeenCalled();
  expect(spawned).toEqual([]);
  expect(internals.gatewayProcess).toBe(child);
};

/** 推进假时钟并让被 await 的定时任务跑完（探针失败那轮不依赖定时器，保险起见）。 */
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  spawned.length = 0;
});

describe('doStartGateway: a running gateway that cannot answer probes is not restarted', () => {
  test('scene from the diagnostics package: ready 8.5 min ago, now probes time out → running, no wait, no kill', async () => {
    // 现场：11:24:19 就绪 → 11:32:58 探针失败（/startupz aborted，/healthz 不回但
    // TCP 可达 → live=true）。此时距上次探针成功已 8.5 分钟 —— 「上一次成功」式
    // 的锚点在这里早已过期，豁免必须不依赖它。
    const { manager, internals, child } = makeSupervisor();
    markAsRunningGateway(internals, child, { readyAgoMs: 8_500_000, outputAgoMs: 500 });
    internals.isGatewayStartupReady = vi.fn(async () => false);
    internals.isGatewayLive = vi.fn(async () => true);

    const status = await manager.startGateway('channel-sync-ensure-ready');
    await settle();

    expectExemptRunningPath(status, internals, child);
  });

  test('same outcome when even TCP is unreachable (live=false)', async () => {
    const { manager, internals, child } = makeSupervisor();
    markAsRunningGateway(internals, child);
    internals.isGatewayStartupReady = vi.fn(async () => false);
    internals.isGatewayLive = vi.fn(async () => false);

    const status = await manager.startGateway('channel-sync-ensure-ready');
    await settle();

    expectExemptRunningPath(status, internals, child);
  });

  test('flips a stale non-running status back to running without passing through starting', async () => {
    const { manager, internals, child } = makeSupervisor();
    (manager as unknown as { status: OpenClawEngineStatus }).status = {
      phase: OpenClawEnginePhase.Starting,
      version: '2026.8.1',
      canRetry: false,
    };
    markAsRunningGateway(internals, child);
    internals.isGatewayLive = vi.fn(async () => true);
    const phases: OpenClawEnginePhase[] = [];
    manager.on('status', (status: OpenClawEngineStatus) => phases.push(status.phase));

    const status = await manager.startGateway('channel-sync-ensure-ready');

    expect(status.phase).toBe(OpenClawEnginePhase.Running);
    // 关键：只发一次 running，绝不再经过 starting（那是 UI 等待面板的触发器，
    // 也正是 11:33:34 ConfigDelivery 把投递误判成「gateway starting」的来源）。
    expect(phases).toEqual([OpenClawEnginePhase.Running]);
  });

  test('a caller arriving while phase is already running emits no status event at all', async () => {
    const { manager, internals, child } = makeSupervisor();
    markAsRunningGateway(internals, child);
    const phases: OpenClawEnginePhase[] = [];
    manager.on('status', (status: OpenClawEngineStatus) => phases.push(status.phase));

    await manager.startGateway('channel-sync-ensure-ready');

    expect(phases).toEqual([]);
  });

  test('a message sent right behind the probe failure is dispatched immediately (no 303s wait)', async () => {
    // 用户可感知的那一半：11:33:48 发消息时主进程在 await 同一个 startGateway。
    // 豁免命中时它必须在当拍返回 running，而不是 303s 之后。
    const { manager, internals, child } = makeSupervisor();
    markAsRunningGateway(internals, child);
    internals.isGatewayLive = vi.fn(async () => true);

    let resolved = false;
    const start = manager.startGateway('channel-sync-ensure-ready').then((status) => {
      resolved = true;
      return status;
    });
    await settle();
    expect(resolved).toBe(true);
    expect((await start).phase).toBe(OpenClawEnginePhase.Running);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('doStartGateway: the exemption is bounded — old path preserved', () => {
  test('cold start (never ready) keeps the wait-then-kill path', async () => {
    const { manager, internals, child } = makeSupervisor();
    internals.lastGatewayReadyAt = null;
    internals.gatewayLastOutputAt.set(child as object, Date.now() - 2_000);
    internals.isGatewayLive = vi.fn(async () => true);

    await manager.startGateway('bootstrap:first-boot');

    expectLegacyWaitKillRespawnPath(internals, child);
  });

  test('silent hang (no recent output) keeps the wait-then-kill path', async () => {
    const { manager, internals, child } = makeSupervisor();
    markAsRunningGateway(internals, child, { outputAgoMs: OUTPUT_FRESH_MS + 1 });
    internals.isGatewayLive = vi.fn(async () => true);

    await manager.startGateway('channel-sync-ensure-ready');

    expectLegacyWaitKillRespawnPath(internals, child);
  });

  test('safety valve: failing for longer than the grace window falls back to the wait-then-kill path even with fresh output', async () => {
    // 永久卡死但仍在打日志：第一次失败在 301s 前，之后一直没恢复过。
    const { manager, internals, child } = makeSupervisor();
    markAsRunningGateway(internals, child, { outputAgoMs: 0 });
    internals.gatewayProbeFailingSince = Date.now() - (PROBE_GRACE_MS + 1);
    internals.isGatewayLive = vi.fn(async () => true);

    await manager.startGateway('channel-sync-ensure-ready');

    expect(internals.isGatewayRunningButUnresponsive()).toBe(false);
    expectLegacyWaitKillRespawnPath(internals, child);
  });

  test('safety valve boundary: exactly at the grace limit is no longer exempt', () => {
    const { internals, child } = makeSupervisor();
    markAsRunningGateway(internals, child);
    internals.gatewayProbeFailingSince = Date.now() - PROBE_GRACE_MS;
    expect(internals.isGatewayRunningButUnresponsive()).toBe(false);

    internals.gatewayProbeFailingSince = Date.now() - (PROBE_GRACE_MS - 1);
    expect(internals.isGatewayRunningButUnresponsive()).toBe(true);
  });

  test('output freshness boundary: exactly at the limit is no longer exempt', () => {
    const { internals, child } = makeSupervisor();
    markAsRunningGateway(internals, child, { outputAgoMs: OUTPUT_FRESH_MS });
    internals.gatewayProbeFailingSince = Date.now() - 1_000;
    expect(internals.isGatewayRunningButUnresponsive()).toBe(false);

    markAsRunningGateway(internals, child, { outputAgoMs: OUTPUT_FRESH_MS - 1 });
    internals.gatewayProbeFailingSince = Date.now() - 1_000;
    expect(internals.isGatewayRunningButUnresponsive()).toBe(true);
  });

  test('never failed a probe since this process started → the predicate alone is false (startGateway stamps it first)', () => {
    // 判定方法自身是纯读：没记过失败起点就为 false。真正的调用点先记起点再判定。
    const { internals, child } = makeSupervisor();
    markAsRunningGateway(internals, child);
    expect(internals.gatewayProbeFailingSince).toBeNull();
    expect(internals.isGatewayRunningButUnresponsive()).toBe(false);
  });

  test('exited process is never exempt', () => {
    const { internals, child } = makeSupervisor();
    markAsRunningGateway(internals, child);
    internals.gatewayProbeFailingSince = Date.now() - 1_000;
    Object.assign(child, { exitCode: 1 });
    expect(internals.isGatewayRunningButUnresponsive()).toBe(false);
  });

  test('no process at all is never exempt', () => {
    const { internals } = makeSupervisor();
    internals.gatewayProcess = null;
    internals.gatewayProbeFailingSince = Date.now() - 1_000;
    expect(internals.isGatewayRunningButUnresponsive()).toBe(false);
  });
});

describe('doStartGateway: failure anchor is per process and resets on recovery', () => {
  test('a probe failure stamps the failure start; a repeated failure keeps the original start', async () => {
    const { manager, internals, child } = makeSupervisor();
    markAsRunningGateway(internals, child);
    internals.isGatewayLive = vi.fn(async () => true);

    await manager.startGateway('channel-sync-ensure-ready');
    const first = internals.gatewayProbeFailingSince;
    expect(first).toBe(Date.now());

    // 100s 后又一次调用，探针还是失败：起点不能被刷新，否则永久卡死永不过期。
    vi.advanceTimersByTime(100_000);
    internals.gatewayLastOutputAt.set(child as object, Date.now());
    await manager.startGateway('channel-sync-ensure-ready');

    expect(internals.gatewayProbeFailingSince).toBe(first);
    expect(internals.gatewayProcess).toBe(child);
    expect(spawned).toEqual([]);
  });

  test('a successful startup probe clears the failure start', async () => {
    const { manager, internals, child } = makeSupervisor();
    markAsRunningGateway(internals, child);
    internals.gatewayProbeFailingSince = Date.now() - (PROBE_GRACE_MS + 1);
    internals.isGatewayStartupReady = vi.fn(async () => true);

    await manager.startGateway('channel-sync-ensure-ready');

    expect(internals.gatewayProbeFailingSince).toBeNull();
    expect(internals.gatewayProcess).toBe(child);
  });

  test('intermittent starvation: a recovery in between restarts the clock, so a later failure is exempt again', async () => {
    // 阵发被饿：失败 →（恢复）→ 再失败。第二轮必须重新从零计时，不能继承第一轮。
    const { manager, internals, child } = makeSupervisor();
    markAsRunningGateway(internals, child);
    internals.isGatewayLive = vi.fn(async () => true);

    // 第一轮：失败，已经持续到窗口边缘。
    await manager.startGateway('channel-sync-ensure-ready');
    internals.gatewayProbeFailingSince = Date.now() - (PROBE_GRACE_MS - 1_000);

    // 中间恢复了：下一次调用 /startupz 通过。
    internals.isGatewayStartupReady = vi.fn(async () => true);
    await manager.startGateway('channel-sync-ensure-ready');
    expect(internals.gatewayProbeFailingSince).toBeNull();

    // 很久之后再被饿：仍然豁免，而不是因为「上一轮快到期」被判死。
    vi.advanceTimersByTime(600_000);
    internals.isGatewayStartupReady = vi.fn(async () => false);
    internals.gatewayLastOutputAt.set(child as object, Date.now());
    const status = await manager.startGateway('channel-sync-ensure-ready');

    expectExemptRunningPath(status, internals, child);
  });

  test('a fresh spawn does not inherit the previous process failure start', async () => {
    const { manager, internals, child } = makeSupervisor();
    // 旧进程的失败起点已经远超窗口（本该落回旧路径被杀）。
    markAsRunningGateway(internals, child, { outputAgoMs: OUTPUT_FRESH_MS + 1 });
    internals.gatewayProbeFailingSince = Date.now() - (PROBE_GRACE_MS + 1);
    internals.isGatewayLive = vi.fn(async () => true);

    await manager.startGateway('channel-sync-ensure-ready');

    expectLegacyWaitKillRespawnPath(internals, child);
    // 新进程不继承旧进程的失败计时。
    expect(internals.gatewayProbeFailingSince).toBeNull();
  });

  test('an existing process that recovers inside the wait clears the failure start', async () => {
    const { manager, internals, child } = makeSupervisor();
    // 从未 ready（冷启动语义）→ 走旧等待路径；等待期间恢复。
    internals.lastGatewayReadyAt = null;
    internals.isGatewayLive = vi.fn(async () => true);
    internals.waitForGatewayReady = vi.fn(async () => true);

    await manager.startGateway('channel-sync-ensure-ready');

    expect(internals.gatewayProbeFailingSince).toBeNull();
    expect(internals.gatewayProcess).toBe(child);
    expect(internals.stopGatewayProcess).not.toHaveBeenCalled();
  });
});
