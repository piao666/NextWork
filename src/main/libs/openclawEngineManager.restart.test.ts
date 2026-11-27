import { type ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { OpenClawEnginePhase } from '../../shared/openclawEngine/constants';

vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd(), isPackaged: false },
}));
vi.mock('./openclawLocalExtensions', () => ({
  syncLocalOpenClawExtensionsIntoRuntime: () => ({ copied: [] }),
  cleanupStaleThirdPartyPluginsFromBundledDir: () => [],
  listLocalOpenClawExtensionIds: () => [],
  ensureThirdPartyPluginPeerLinks: () => [],
  healThirdPartyPluginSdkSubpaths: () => [],
  healBrokenThirdPartyExtensionDirs: () => [],
}));

import { OpenClawEngineManager, type OpenClawEngineStatus } from './openclawEngineManager';

interface SupervisorInternals {
  gatewayProcess: ChildProcess | null;
  gatewayRecentOutput: WeakMap<ChildProcess, string[]>;
  gatewayLastOutputAt: WeakMap<ChildProcess, number>;
  gatewayRestartAttempt: number;
  gatewayRestartTimer: ReturnType<typeof setTimeout> | null;
  startGatewayPromise: Promise<OpenClawEngineStatus> | null;
  attachGatewayExitHandlers: (child: ChildProcess) => void;
  gatewayGenerationByProcess: WeakMap<ChildProcess, number>;
  gatewayLifecycleGeneration: number;
  abandonedRestartStops: WeakSet<object>;
  waitForGatewayReady: (port: number, timeoutMs: number) => Promise<boolean>;
  isGatewayStartupReady: (port: number) => Promise<boolean>;
  setStatus: (status: OpenClawEngineStatus) => void;
  doStartGateway: () => Promise<OpenClawEngineStatus>;
  resolveRuntimeMetadata: () => { root: string | null; version: string | null };
}

const makeChild = (): ChildProcess => Object.assign(new EventEmitter(), {
  pid: 123,
  exitCode: null as number | null,
  signalCode: null as NodeJS.Signals | null,
  kill: vi.fn(() => true),
}) as unknown as ChildProcess;

/**
 * Finish a fake process the way Node finishes a real one.
 *
 * Recovery listens for `close` — the point at which the stdio pipes are known
 * to be drained — so a test that emits only `exit` exercises nothing.
 */
function closeChild(child: ChildProcess, code: number | null): void {
  child.exitCode = code;
  child.emit('exit', code);
  child.emit('close', code);
}

function makeSupervisor() {
  // Avoid the constructor's user-data/runtime setup. These tests exercise the
  // real supervisor methods with fake processes and no gateway or disk writes.
  const manager = Object.assign(Object.create(OpenClawEngineManager.prototype), {
    status: { phase: OpenClawEnginePhase.Running, version: '2026.8.1', canRetry: false },
    desiredVersion: '2026.8.1',
    gatewayProcess: null,
    gatewayRecentOutput: new WeakMap(),
    gatewayLastOutputAt: new WeakMap(),
    gatewayGenerationByProcess: new WeakMap(),
    gatewayFailureByProcess: new WeakMap(),
    expectedGatewayExits: new WeakSet(),
    abandonedRestartStops: new WeakSet(),
    gatewayRestartTimer: null,
    gatewayRestartWait: null,
    gatewayRestartAttempt: 0,
    gatewayLifecycleGeneration: 0,
    shutdownRequested: false,
    gatewayPort: 18789,
    startGatewayPromise: null,
    stopGatewayPromise: null,
    restartGatewayPromise: null,
    gatewaySelfRestartNotedAt: null,
    resolveRuntimeMetadata: () => ({ root: '/runtime', version: '2026.8.1' }),
    cleanupStaleGatewayLocksSafely: vi.fn(),
  }) as OpenClawEngineManager;
  const internals = manager as unknown as SupervisorInternals;
  const child = makeChild();
  internals.gatewayProcess = child;
  internals.gatewayRecentOutput.set(child, ['gateway stopped']);
  internals.attachGatewayExitHandlers(child);
  const phases: OpenClawEnginePhase[] = [];
  manager.on('status', (status: OpenClawEngineStatus) => phases.push(status.phase));
  return { manager, internals, child, phases };
}

beforeEach(() => {
  vi.useFakeTimers();
  // Windows shutdown probes liveness with `kill(pid, 0)`. Without this stub the
  // probe reaches a real process that happens to own PID 123, and a missing one
  // reports ESRCH — which shutdown reads as "already exited" and settles early.
  vi.spyOn(process, 'kill').mockReturnValue(true);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('OpenClaw gateway restart supervision', () => {
  test('keeps one startup screen and never starts the replacement before the old process exits', async () => {
    const { manager, internals, child, phases } = makeSupervisor();
    const start = vi.spyOn(manager, 'startGateway').mockImplementation(async () => {
      expect((await manager.ensureReady()).phase).toBe(OpenClawEnginePhase.Starting);
      internals.setStatus({ phase: OpenClawEnginePhase.Running, version: '2026.8.1', canRetry: false });
      return manager.getStatus();
    });
    const first = manager.restartGateway('mcp-change');
    const concurrent = manager.restartGateway('another-config-change');

    await vi.advanceTimersByTimeAsync(5_300);
    expect(start).not.toHaveBeenCalled();
    expect(phases).toEqual([OpenClawEnginePhase.Starting]);
    closeChild(child, 0);
    await Promise.all([first, concurrent]);

    expect(start).toHaveBeenCalledOnce();
    expect(phases).toEqual([OpenClawEnginePhase.Starting, OpenClawEnginePhase.Running]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('keeps the old process reference and fails restart when termination is unconfirmed', async () => {
    const { manager, internals, child, phases } = makeSupervisor();
    const start = vi.spyOn(manager, 'startGateway');
    const pending = manager.restartGateway('mcp-change');
    const rejected = expect(pending).rejects.toThrow('did not exit after SIGKILL');
    await vi.advanceTimersByTimeAsync(process.platform === 'win32' ? 36_000 : 8_000);
    await rejected;

    expect(internals.gatewayProcess).toBe(child);
    expect(start).not.toHaveBeenCalled();
    expect(phases).toEqual([OpenClawEnginePhase.Starting, OpenClawEnginePhase.Error]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('restarts when the process that outlived a failed stop finally exits', async () => {
    const { manager, internals, child, phases } = makeSupervisor();
    internals.gatewayGenerationByProcess.set(child, internals.gatewayLifecycleGeneration);
    const start = vi.spyOn(manager, 'startGateway').mockImplementation(async () => {
      internals.setStatus({ phase: OpenClawEnginePhase.Running, version: '2026.8.1', canRetry: false });
      return manager.getStatus();
    });
    const pending = manager.restartGateway('mcp-change');
    const rejected = expect(pending).rejects.toThrow('did not exit after SIGKILL');
    await vi.advanceTimersByTimeAsync(process.platform === 'win32' ? 36_000 : 8_000);
    await rejected;
    expect(start).not.toHaveBeenCalled();

    // The stop gave up, but the process still went away on its own — the very
    // confirmation the stop could not get, and the restart's precondition.
    closeChild(child, 1);
    expect(internals.gatewayRestartAttempt).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(start).toHaveBeenCalledOnce();
  });

  test('leaves an abandoned restart alone once the lifecycle has moved on', async () => {
    const { manager, internals, child, phases } = makeSupervisor();
    internals.gatewayGenerationByProcess.set(child, internals.gatewayLifecycleGeneration);
    const start = vi.spyOn(manager, 'startGateway');
    const pending = manager.restartGateway('mcp-change');
    const rejected = expect(pending).rejects.toThrow('did not exit after SIGKILL');
    await vi.advanceTimersByTimeAsync(process.platform === 'win32' ? 36_000 : 8_000);
    await rejected;

    // The app quit in the meantime: a plain stopGateway() advances the
    // generation, and that decision outranks finishing the restart.
    internals.gatewayLifecycleGeneration += 1;
    closeChild(child, 1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(internals.gatewayRestartAttempt).toBe(0);
    expect(start).not.toHaveBeenCalled();
  });

  test('does not restart after an ordinary expected exit', async () => {
    const { manager, internals, child, phases } = makeSupervisor();
    internals.expectedGatewayExits.add(child);
    const start = vi.spyOn(manager, 'startGateway');

    closeChild(child, 0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(start).not.toHaveBeenCalled();
    expect(phases).toEqual([]);
  });

  test('does not classify a crash until the child has closed its streams', async () => {
    const { manager, internals, child, phases } = makeSupervisor();

    // `exit` alone means the process is gone, but its last stderr chunk can
    // still be in flight — and those are the lines that decide whether this is
    // a config failure, a plugin failure, or an ordinary crash.
    child.exitCode = 1;
    child.emit('exit', 1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(phases).toEqual([]);
    expect(internals.gatewayProcess).toBe(child);

    // `close` is the point where nothing more can arrive.
    internals.gatewayRecentOutput.set(child, ['gateway stopped', 'refusing to report the gateway ready']);
    child.emit('close', 1);
    expect(phases.length).toBeGreaterThan(0);
  });

  test('keeps recoverable crashes in starting while waiting for automatic recovery', async () => {
    const { manager, internals, child, phases } = makeSupervisor();
    const start = vi.spyOn(manager, 'startGateway').mockImplementation(async () => {
      internals.setStatus({ phase: OpenClawEnginePhase.Running, version: '2026.8.1', canRetry: false });
      return manager.getStatus();
    });
    closeChild(child, 1);

    expect(phases).toEqual([OpenClawEnginePhase.Starting]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(start).toHaveBeenCalledWith('auto-restart-after-crash');
    expect(phases).toEqual([OpenClawEnginePhase.Starting, OpenClawEnginePhase.Running]);
  });

  test('shows error only after the automatic restart budget is exhausted', () => {
    const { manager, internals, child, phases } = makeSupervisor();
    internals.gatewayRestartAttempt = 5;
    closeChild(child, 1);

    expect(phases).toEqual([OpenClawEnginePhase.Error]);
    expect(manager.getStatus().canRetry).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('immediately reports invalid configuration and cancels any already scheduled retry', () => {
    const { internals, child, phases } = makeSupervisor();
    child.emit('error', new Error('gateway error'));
    internals.gatewayRecentOutput.set(child, ['Invalid config at openclaw.json.']);
    closeChild(child, 1);

    expect(phases).toEqual([OpenClawEnginePhase.Starting, OpenClawEnginePhase.Error]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('retries failed spawns without waiting for an exit event that may never arrive', () => {
    const { internals, child, phases } = makeSupervisor();
    Object.defineProperty(child, 'pid', { value: undefined });
    child.emit('error', new Error('spawn ENOENT'));

    expect(internals.gatewayProcess).toBeNull();
    expect(phases).toEqual([OpenClawEnginePhase.Starting]);
    expect(vi.getTimerCount()).toBe(1);
  });

  test('does not let a stale readiness response overwrite an exited process state', async () => {
    const { internals, child, phases } = makeSupervisor();
    let resolveProbe!: (ready: boolean) => void;
    vi.spyOn(internals, 'isGatewayStartupReady').mockReturnValue(new Promise((resolve) => {
      resolveProbe = resolve;
    }));
    const ready = internals.waitForGatewayReady(18789, 300_000);
    closeChild(child, 1);
    resolveProbe(true);

    await expect(ready).resolves.toBe(false);
    expect(phases).toEqual([OpenClawEnginePhase.Starting]);
  });

  // 2026-11-24 线上 9 连超时案：300s 一刀切与引擎 plugins.bootstrap 实测
  // ~270s 的基线擦线，缓存稍冷即被误杀并循环重启。超时改为双层判定
  // （stall 窗口 + 硬顶），下面三例钉死三个语义。
  test('keeps waiting past the baseline timeout while the gateway keeps emitting output', async () => {
    const { internals, child } = makeSupervisor();
    vi.spyOn(internals, 'isGatewayStartupReady').mockResolvedValue(false);
    const ready = internals.waitForGatewayReady(18789, 300_000);
    const settled = vi.fn();
    void ready.then(settled);

    // 慢机型形态：每 30s（假时钟）都还有输出。越过 300s 基线后仍不能判死。
    for (let i = 0; i < 13; i += 1) {
      internals.gatewayLastOutputAt.set(child, Date.now());
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(settled).not.toHaveBeenCalled();

    // 一旦网关静默超过 stall 窗口（90s 无输出），才允许超时。
    await vi.advanceTimersByTimeAsync(90_000);
    await expect(ready).resolves.toBe(false);
  });

  test('still times out at the baseline window when the gateway never emits output', async () => {
    const { internals } = makeSupervisor();
    vi.spyOn(internals, 'isGatewayStartupReady').mockResolvedValue(false);
    const ready = internals.waitForGatewayReady(18789, 300_000);

    await vi.advanceTimersByTimeAsync(300_000);
    await expect(ready).resolves.toBe(false);
  });

  test('still times out at the hard cap even while the gateway keeps emitting output', async () => {
    const { internals, child } = makeSupervisor();
    vi.spyOn(internals, 'isGatewayStartupReady').mockResolvedValue(false);
    const ready = internals.waitForGatewayReady(18789, 300_000);

    // 持续有输出也不能无限等：750s（GATEWAY_BOOT_MAX_TIMEOUT_MS）硬顶必须生效。
    for (let i = 0; i < 26; i += 1) {
      internals.gatewayLastOutputAt.set(child, Date.now());
      await vi.advanceTimersByTimeAsync(30_000);
    }
    await expect(ready).resolves.toBe(false);
  });

  test('waits for an in-flight startup to acknowledge cancellation before returning from stop', async () => {
    const { manager, internals, child } = makeSupervisor();
    let resolveStartup!: (status: OpenClawEngineStatus) => void;
    internals.startGatewayPromise = new Promise((resolve) => { resolveStartup = resolve; });
    const stopped = vi.fn();
    const pending = manager.stopGateway({ restarting: true }).then(stopped);
    closeChild(child, 0);
    await vi.advanceTimersByTimeAsync(1);
    expect(stopped).not.toHaveBeenCalled();
    resolveStartup(manager.getStatus());
    await pending;
    expect(manager.getStatus().phase).toBe(OpenClawEnginePhase.Starting);
  });

  test('a plain stop settles on ready so a later config sync cannot mistake it for a live startup', async () => {
    // Gateway repair (main.ts repairOpenClawGatewayState) stops the gateway with a
    // plain stop before rebuilding config. With restarting:true the supervisor leaves
    // phase at Starting even though nothing is booting; the repair's own
    // syncOpenClawConfig then reads that as an in-flight startup and waits out
    // GATEWAY_BOOT_TIMEOUT_MS (300s) before failing the whole repair with
    // "Restarting OpenClaw gateway...". It must settle on ready instead.
    const { manager, child } = makeSupervisor();
    const pending = manager.stopGateway();
    closeChild(child, 0);
    await vi.advanceTimersByTimeAsync(1);
    await pending;

    expect(manager.getStatus().phase).toBe(OpenClawEnginePhase.Ready);
  });

  test('keeps start callers waiting until automatic recovery reaches running', async () => {
    const { manager, internals, child } = makeSupervisor();
    const attempt = vi.spyOn(internals, 'doStartGateway')
      .mockImplementationOnce(async () => {
        closeChild(child, 1);
        return manager.getStatus();
      })
      .mockImplementationOnce(async () => {
        internals.setStatus({ phase: OpenClawEnginePhase.Running, version: '2026.8.1', canRetry: false });
        return manager.getStatus();
      });
    const settled = vi.fn();
    const pending = manager.startGateway('initial-start').then((status) => { settled(); return status; });

    await vi.advanceTimersByTimeAsync(2_900);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await expect(pending).resolves.toMatchObject({ phase: OpenClawEnginePhase.Running });
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  test('consumes a retry even when its timer fires before the failed attempt settles', async () => {
    const { manager, internals, child } = makeSupervisor();
    let finishAttempt!: (status: OpenClawEngineStatus) => void;
    const attempt = vi.spyOn(internals, 'doStartGateway')
      .mockImplementationOnce(() => {
        closeChild(child, 1);
        return new Promise((resolve) => { finishAttempt = resolve; });
      })
      .mockImplementationOnce(async () => {
        internals.setStatus({ phase: OpenClawEnginePhase.Running, version: '2026.8.1', canRetry: false });
        return manager.getStatus();
      });
    const pending = manager.startGateway('initial-start');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(attempt).toHaveBeenCalledOnce();
    finishAttempt(manager.getStatus());

    await expect(pending).resolves.toMatchObject({ phase: OpenClawEnginePhase.Running });
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  test('cancels a retry wait when explicitly stopped without hanging either caller', async () => {
    const { manager, internals, child } = makeSupervisor();
    const attempt = vi.spyOn(internals, 'doStartGateway').mockImplementationOnce(async () => {
      closeChild(child, 1);
      return manager.getStatus();
    });
    const starting = manager.startGateway('initial-start');
    await vi.advanceTimersByTimeAsync(1_000);
    await manager.stopGateway();
    await starting;
    await vi.advanceTimersByTimeAsync(10_000);

    expect(attempt).toHaveBeenCalledOnce();
    expect(manager.getStatus().phase).toBe(OpenClawEnginePhase.Ready);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('does not respawn when an ordinary stop joins an in-flight restart', async () => {
    const { manager, child } = makeSupervisor();
    const start = vi.spyOn(manager, 'startGateway');
    const restarting = manager.restartGateway('mcp-change');
    const stopping = manager.stopGateway();
    closeChild(child, 0);
    await Promise.all([restarting, stopping]);

    expect(start).not.toHaveBeenCalled();
    expect(manager.getStatus().phase).toBe(OpenClawEnginePhase.Ready);
  });

  test('resolves an active recovery as error when config validation cancels its retry', async () => {
    const { manager, internals, child } = makeSupervisor();
    const attempt = vi.spyOn(internals, 'doStartGateway').mockImplementationOnce(async () => {
      child.emit('error', new Error('gateway error'));
      return manager.getStatus();
    });
    const starting = manager.startGateway('initial-start');
    await vi.advanceTimersByTimeAsync(1_000);
    internals.gatewayRecentOutput.set(child, ['Invalid config at openclaw.json.']);
    closeChild(child, 1);

    await expect(starting).resolves.toMatchObject({ phase: OpenClawEnginePhase.Error });
    expect(attempt).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('does not hide a missing runtime behind an existing starting status', async () => {
    const { manager, internals } = makeSupervisor();
    internals.setStatus({ phase: OpenClawEnginePhase.Starting, version: '2026.8.1', canRetry: false });
    vi.spyOn(internals, 'resolveRuntimeMetadata').mockReturnValue({ root: null, version: null });
    await expect(manager.ensureReady()).resolves.toMatchObject({ phase: OpenClawEnginePhase.NotInstalled });
  });

  test('does not launch a gateway for a background start arriving during an ordinary stop', async () => {
    const { manager, internals, child } = makeSupervisor();
    const attempt = vi.spyOn(internals, 'doStartGateway');
    const stopping = manager.stopGateway();
    const backgroundStart = manager.startGateway('channel-sync-ensure-ready');
    closeChild(child, 0);
    await stopping;

    await expect(backgroundStart).resolves.toMatchObject({ phase: OpenClawEnginePhase.Ready });
    expect(attempt).not.toHaveBeenCalled();
  });

  test('settles the public start promise after all five automatic attempts fail', async () => {
    const { manager, internals, phases } = makeSupervisor();
    const attempt = vi.spyOn(internals, 'doStartGateway').mockImplementation(async () => {
      const nextChild = makeChild();
      internals.gatewayProcess = nextChild;
      internals.gatewayRecentOutput.set(nextChild, ['startup worker failed']);
      internals.attachGatewayExitHandlers(nextChild);
      closeChild(nextChild, 1);
      return manager.getStatus();
    });
    const starting = manager.startGateway('initial-start');
    await vi.advanceTimersByTimeAsync(68_000);

    await expect(starting).resolves.toMatchObject({ phase: OpenClawEnginePhase.Error });
    expect(attempt).toHaveBeenCalledTimes(6);
    expect(phases).toEqual([
      ...Array.from({ length: 5 }, () => OpenClawEnginePhase.Starting),
      OpenClawEnginePhase.Error,
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
