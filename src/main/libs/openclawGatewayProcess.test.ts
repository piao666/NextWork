import * as childProcess from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from 'vitest';

import { spawnOpenClawGatewayProcess, stopOpenClawGatewayProcess, isOwnGatewayCommandLine } from './openclawGatewayProcess';

type ChildProcess = childProcess.ChildProcess;

// Windows shutdown terminates through `taskkill`. The real one must never run
// against a fake child — PID 123 belongs to whatever this machine says it does
// — so it is stubbed for the whole file and the stub is what the tests count.
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return { ...actual, execFileSync: vi.fn(() => '') };
});

const execFileSyncMock = childProcess.execFileSync as unknown as Mock;

const tempDirs: string[] = [];

function makeEntry(source: string): { cwd: string; entryPath: string } {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw gateway process '));
  tempDirs.push(cwd);
  const entryPath = path.join(cwd, 'gateway entry.cjs');
  fs.writeFileSync(entryPath, source);
  return { cwd, entryPath };
}

async function readResult(child: ChildProcess): Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('stopOpenClawGatewayProcess', () => {
  const isWindows = process.platform === 'win32';
  // Windows takes far longer to confirm an exit it already forced.
  const forceWaitMs = isWindows ? 30_000 : 2_000;

  /**
   * The termination requests actually issued.
   *
   * Shutdown kills the *process tree*, so there is no `child.kill` call to
   * assert on: Windows goes through `taskkill`, POSIX through `process.kill`.
   * Signal 0 is the liveness probe, not a termination, and is filtered out.
   */
  const terminationCalls = (): Array<unknown[]> => (
    isWindows
      ? execFileSyncMock.mock.calls.filter(([command]) => command === 'taskkill')
      : vi.mocked(process.kill).mock.calls.filter(([, signal]) => signal !== 0 && signal !== undefined)
  );
  const terminationSignals = (): unknown[] => (
    vi.mocked(process.kill).mock.calls
      .map(([, signal]) => signal)
      .filter((signal) => signal !== 0 && signal !== undefined)
  );

  beforeEach(() => {
    // A fake child must never probe — or signal — a real process that happens
    // to own PID 123.
    vi.spyOn(process, 'kill').mockReturnValue(true);
    execFileSyncMock.mockReset();
    execFileSyncMock.mockReturnValue('');
    execFileSyncMock.mockClear();
  });

  const makeChild = () => Object.assign(new EventEmitter(), {
    pid: 123,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: vi.fn(() => true),
  }) as unknown as ChildProcess;

  test('waits for slow graceful shutdown without reporting an early stop', async () => {
    vi.useFakeTimers();
    const child = makeChild();
    const stopped = vi.fn();
    const pending = stopOpenClawGatewayProcess(child).then(stopped);

    await vi.advanceTimersByTimeAsync(5_300);
    expect(terminationCalls()).toHaveLength(1);
    // The gateway's own children are what actually leak, so the tree walk —
    // never a bare `child.kill` — is what has to run here.
    expect(child.kill).not.toHaveBeenCalled();
    expect(stopped).not.toHaveBeenCalled();
    child.emit('exit', 0, null);
    await pending;
    expect(stopped).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('escalates to SIGKILL and still waits for the exit event', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const child = makeChild();
    const stopped = vi.fn();
    const pending = stopOpenClawGatewayProcess(child).then(stopped);

    await vi.advanceTimersByTimeAsync(6_000);
    expect(terminationCalls()).toHaveLength(2);
    if (!isWindows) {
      expect(terminationSignals()).toEqual(['SIGTERM', 'SIGKILL']);
    }
    expect(stopped).not.toHaveBeenCalled();
    child.emit('exit', null, 'SIGKILL');
    await pending;
    expect(stopped).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(child.listenerCount('exit')).toBe(0);
    expect(child.listenerCount('error')).toBe(0);
  });

  test('rejects when force termination fails to produce an exit', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const child = makeChild();
    const pending = stopOpenClawGatewayProcess(child);
    const rejected = expect(pending).rejects.toThrow('did not exit after SIGKILL');

    await vi.advanceTimersByTimeAsync(6_000 + forceWaitMs);
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
    expect(child.listenerCount('exit')).toBe(0);
    expect(child.listenerCount('error')).toBe(0);
  });

  // The POSIX path lets a signal error through; Windows folds a failed
  // `taskkill` into "already gone", so each platform gets its own expectation.
  test.skipIf(isWindows)('preserves kill errors and continues waiting for actual exit', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const child = makeChild();
    vi.mocked(process.kill).mockImplementation(() => { throw new Error('EPERM'); });
    const pending = stopOpenClawGatewayProcess(child);
    const rejected = expect(pending).rejects.toThrow('EPERM');

    await vi.advanceTimersByTimeAsync(6_000 + forceWaitMs);
    await rejected;
    expect(terminationCalls()).toHaveLength(2);
  });

  test.skipIf(!isWindows)('keeps waiting when taskkill itself fails', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const child = makeChild();
    execFileSyncMock.mockImplementation(() => { throw new Error('EPERM'); });
    const stopped = vi.fn();
    const pending = stopOpenClawGatewayProcess(child).then(stopped);
    const rejected = expect(pending).rejects.toThrow('did not exit after SIGKILL');

    // A refusing taskkill is not a reason to settle early: the process may
    // still be tearing down, and only a confirmed exit may release the caller.
    await vi.advanceTimersByTimeAsync(6_000 + forceWaitMs);
    await rejected;
    expect(terminationCalls()).toHaveLength(2);
    expect(stopped).not.toHaveBeenCalled();
  });

  test('recognizes an already completed signal exit', async () => {
    const child = makeChild();
    child.signalCode = 'SIGTERM';
    await stopOpenClawGatewayProcess(child);
    expect(terminationCalls()).toHaveLength(0);
  });

  // Windows finishes tearing a process down before, or long after, Electron
  // delivers its exit event — the two ways the old two-second deadline either
  // killed a live gateway or flagged a dead one as unkillable.
  test.skipIf(!isWindows)('recognizes a stale child whose Windows process is already gone', async () => {
    vi.useFakeTimers();
    const child = makeChild();
    vi.mocked(process.kill).mockImplementation(() => {
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    });

    await stopOpenClawGatewayProcess(child);

    expect(terminationCalls()).toHaveLength(0);
  });

  test.skipIf(!isWindows)('accepts OS-confirmed termination while the exit event is delayed', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const child = makeChild();
    const stopped = vi.fn();
    const pending = stopOpenClawGatewayProcess(child).then(stopped);

    // SIGTERM is ignored, so the force kill lands at the grace deadline.
    await vi.advanceTimersByTimeAsync(6_000);
    expect(terminationCalls()).toHaveLength(2);
    expect(stopped).not.toHaveBeenCalled();

    // The kernel has it gone; the exit event has not arrived.
    vi.mocked(process.kill).mockImplementation(() => {
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    });
    await vi.advanceTimersByTimeAsync(250);
    await pending;
    expect(stopped).toHaveBeenCalledOnce();
  });

  test.skipIf(!isWindows)('waits for slow teardown past the old two-second deadline', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const child = makeChild();
    const stopped = vi.fn();
    const pending = stopOpenClawGatewayProcess(child).then(stopped);

    // Past the POSIX deadline the promise must still be pending: nothing has
    // confirmed the exit, and a respawn now would race the dying process.
    await vi.advanceTimersByTimeAsync(6_000 + 5_000);
    expect(stopped).not.toHaveBeenCalled();

    child.emit('exit', null, 'SIGKILL');
    await pending;
    expect(stopped).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test.skipIf(!isWindows)('does not accept access-denied as proof of exit', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const child = makeChild();
    vi.mocked(process.kill).mockImplementation(() => {
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    });
    const pending = stopOpenClawGatewayProcess(child);
    const rejected = expect(pending).rejects.toThrow('did not exit after SIGKILL');

    await vi.advanceTimersByTimeAsync(6_000 + forceWaitMs + 1_000);
    await rejected;
  });
});

describe('spawnOpenClawGatewayProcess', () => {
  test('propagates Node mode to gateway workers while preserving launch arguments and environment', async () => {
    const entry = makeEntry(`
      const { spawnSync } = require('node:child_process');
      const worker = spawnSync(process.execPath, [
        '-e', 'process.stdout.write(process.env.ELECTRON_RUN_AS_NODE || "missing")',
      ], { encoding: 'utf8' });
      if (worker.status !== 0) throw new Error(worker.stderr);
      console.log(JSON.stringify({
        args: process.argv.slice(2),
        execArgv: process.execArgv,
        cwd: process.cwd(),
        nodeMode: process.env.ELECTRON_RUN_AS_NODE,
        workerNodeMode: worker.stdout,
        marker: process.env.OPENCLAW_TEST_MARKER,
      }));
    `);
    const args = ['gateway', '--port', '18789', 'argument with spaces'];
    const execArgv = ['--max-old-space-size=256'];
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '0', OPENCLAW_TEST_MARKER: 'preserved' };

    const result = await readResult(spawnOpenClawGatewayProcess({
      executablePath: process.execPath,
      ...entry,
      args,
      execArgv,
      env,
    }));

    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      args,
      execArgv,
      cwd: fs.realpathSync(entry.cwd),
      nodeMode: '1',
      workerNodeMode: '1',
      marker: 'preserved',
    });
    expect(env.ELECTRON_RUN_AS_NODE).toBe('0');
  });

  test('reports gateway failures and stderr to the supervisor', async () => {
    const entry = makeEntry('process.stderr.write("gateway failed"); process.exitCode = 7;');

    const result = await readResult(spawnOpenClawGatewayProcess({
      executablePath: process.execPath,
      ...entry,
      args: [],
      execArgv: [],
      env: process.env,
    }));

    expect(result).toEqual({ code: 7, stdout: '', stderr: 'gateway failed' });
  });
});

describe('isOwnGatewayCommandLine', () => {
  // isOwnGatewayCommandLine branches on process.platform; the tests pin it so
  // they behave identically on every CI runner.
  const withPlatform = (platform: NodeJS.Platform, run: () => void): void => {
    const original = process.platform;
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    try {
      run();
    } finally {
      Object.defineProperty(process, 'platform', { value: original, configurable: true });
    }
  };

  const CMDLINE = '"C:/Program Files/NextWork/node.exe" "C:/Users/w\'k/AppData/Roaming/Nextwork/openclaw-8.1/vendor/openclaw-8.1/current/gateway-launcher.cjs" gateway --bind loopback --port 18789 --token secret';

  test('matches a gateway launched from our runtime tree', () => {
    expect(isOwnGatewayCommandLine(
      CMDLINE,
      "C:/Users/w'k/AppData/Roaming/Nextwork/openclaw-8.1/vendor/openclaw-8.1/current",
    )).toBe(true);
  });

  test('win32: path casing drift between spawn and runtime root still matches', () => {
    // 2026-11-10 live user: the same install showed up as Nextwork in one
    // record and NextWork in another, and the case-sensitive includes rejected
    // the orphan reclaim until the restart circuit breaker gave up.
    withPlatform('win32', () => {
      expect(isOwnGatewayCommandLine(
        CMDLINE,
        "C:/Users/w'k/AppData/Roaming/NextWork/openclaw-8.1/vendor/openclaw-8.1/current",
      )).toBe(true);
    });
  });

  test('non-windows platforms keep exact path matching', () => {
    withPlatform('linux', () => {
      expect(isOwnGatewayCommandLine(
        CMDLINE,
        "C:/Users/w'k/AppData/Roaming/NextWork/openclaw-8.1/vendor/openclaw-8.1/current",
      )).toBe(false);
    });
  });

  test('rejects a gateway from another runtime tree', () => {
    expect(isOwnGatewayCommandLine(
      '"C:/Program Files/OtherApp/node.exe" "C:/Other/runtime/gateway-launcher.cjs" gateway --port 1',
      "C:/Users/w'k/AppData/Roaming/Nextwork/openclaw-8.1/vendor/openclaw-8.1/current",
    )).toBe(false);
  });

  test('rejects a node process from our tree without the gateway subcommand', () => {
    expect(isOwnGatewayCommandLine(
      '"C:/Program Files/NextWork/node.exe" "C:/Users/w\'k/AppData/Roaming/Nextwork/openclaw-8.1/vendor/openclaw-8.1/current/cli.mjs" mcp serve',
      "C:\Users\w'k\AppData\Roaming\Nextwork\openclaw-8.1\vendor\openclaw-8.1\current",
    )).toBe(false);
  });
});
