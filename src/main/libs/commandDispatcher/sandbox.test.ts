import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { runInSandbox } from './sandbox';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn() };
});

interface FakeChild {
  stdout: EventEmitter;
  stderr: EventEmitter;
  pid: number;
  kill: ReturnType<typeof vi.fn>;
  emit(event: string, ...args: unknown[]): boolean;
}

const createFakeChild = (pid: number): FakeChild => {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    pid,
    kill: vi.fn(),
  }) as unknown as FakeChild;
  return child;
};

const mockedSpawn = vi.mocked(spawn);

let realPlatform: string;

beforeEach(() => {
  realPlatform = process.platform;
  mockedSpawn.mockReset();
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform });
});

describe('runInSandbox', () => {
  test('runs powershell with UTF-8 prelude on windows and resolves on exit code 0', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const child = createFakeChild(100);
    mockedSpawn.mockReturnValueOnce(child as never);

    const resultPromise = runInSandbox('Write-Output ok', { timeoutMs: 5_000 });
    child.stdout.emit('data', Buffer.from('ok'));
    child.emit('close', 0);
    const result = await resultPromise;

    expect(mockedSpawn).toHaveBeenCalledWith(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Write-Output ok'],
      { windowsHide: true },
    );
    expect(result).toEqual({ exitCode: 0, stdout: 'ok', stderr: '', timedOut: false });
  });

  test('runs bash -c on non-windows platforms', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const child = createFakeChild(101);
    mockedSpawn.mockReturnValueOnce(child as never);

    const resultPromise = runInSandbox('echo hi', { timeoutMs: 5_000 });
    child.emit('close', 0);
    await resultPromise;

    expect(mockedSpawn).toHaveBeenCalledWith('bash', ['-c', 'echo hi']);
  });

  test('resolves with exit code 124 on timeout and kills the process tree on windows', async () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const child = createFakeChild(200);
      const killerChild = createFakeChild(201);
      mockedSpawn
        .mockReturnValueOnce(child as never)
        .mockReturnValueOnce(killerChild as never);

      const resultPromise = runInSandbox('Start-Sleep 60', { timeoutMs: 1_000 });
      // Fires the timeout, which spawns taskkill; a real killed process then
      // emits close, which the fake child needs manually.
      vi.advanceTimersByTime(1_000);
      child.emit('close', null);
      const result = await resultPromise;

      expect(result.timedOut).toBe(true);
      expect(result.exitCode).toBe(124);
      expect(result.stderr).toContain('TIMEOUT');
      expect(child.kill).not.toHaveBeenCalled();
      expect(mockedSpawn).toHaveBeenLastCalledWith(
        'taskkill',
        ['/T', '/F', '/PID', '200'],
        { windowsHide: true, stdio: 'ignore' },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test('falls back to child.kill when taskkill cannot be spawned', async () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const child = createFakeChild(300);
      child.kill = vi.fn(() => {
        queueMicrotask(() => child.emit('close', null));
      });
      mockedSpawn
        .mockImplementationOnce(() => child as never)
        .mockImplementationOnce(() => {
          // spawn failures surface as an async 'error' event, never a throw.
          const killerChild = createFakeChild(301);
          queueMicrotask(() => killerChild.emit('error', new Error('taskkill missing')));
          return killerChild as never;
        });

      const resultPromise = runInSandbox('Start-Sleep 60', { timeoutMs: 500 });
      vi.advanceTimersByTime(500);
      const result = await resultPromise;

      expect(result.timedOut).toBe(true);
      expect(child.kill).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test('captures spawn errors as exit code -1 with the message in stderr', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const child = createFakeChild(400);
    mockedSpawn.mockReturnValueOnce(child as never);

    const resultPromise = runInSandbox('whatever', { timeoutMs: 5_000 });
    child.emit('error', new Error('powershell.exe not found'));
    const result = await resultPromise;

    expect(result.exitCode).toBe(-1);
    expect(result.stderr).toContain('powershell.exe not found');
  });

  test('truncates captured output to the receipt limit', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const child = createFakeChild(500);
    mockedSpawn.mockReturnValueOnce(child as never);

    const resultPromise = runInSandbox('spam', { timeoutMs: 5_000 });
    child.stdout.emit('data', Buffer.from('x'.repeat(10_000)));
    child.emit('close', 0);
    const result = await resultPromise;

    expect(result.stdout.length).toBe(4_096);
  });
});
