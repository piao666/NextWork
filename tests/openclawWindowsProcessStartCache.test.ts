import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import ts from 'typescript';
import { describe, expect, test, vi } from 'vitest';

const Platform = { Windows: 'win32', Darwin: 'darwin', Linux: 'linux' } as const;
const selfPid = 1234;
const foreignPid = 5678;
const startedAt = Date.UTC(2026, 10, 4, 1, 36, 31);

function readPatchedIdentitySource() {
  const patch = fs.readFileSync(path.resolve(
    'scripts/patches/v2026.8.1/openclaw-windows-self-process-start-cache.patch',
  ), 'utf8').replace(/\r\n/g, '\n');
  const hunks = patch.slice(patch.indexOf('@@ '));
  return hunks.split('\n')
    .filter(line => line.startsWith('+') || line.startsWith(' '))
    .map(line => line.slice(1)).join('\n');
}

function loadPatchedIdentity(platform: string = Platform.Windows) {
  const compiled = ts.transpileModule(readPatchedIdentitySource(), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const getPlatformProcessStartTime = vi.fn<(pid: number) => number | null>(() => startedAt);
  const getProcessStartTime = vi.fn<(pid: number) => number | null>(() => 42);
  const exports = {} as { getFileLockProcessStartTime: (pid: number) => number | null };
  vm.runInNewContext(compiled, {
    exports,
    process: { pid: selfPid, platform },
    isValidPid: (pid: number) => Number.isInteger(pid) && pid > 0,
    getPlatformProcessStartTime,
    getProcessStartTime,
  });
  return { ...exports, getPlatformProcessStartTime, getProcessStartTime };
}

describe('OpenClaw Windows file-lock process identity cache', () => {
  test('ships the tested patch in the checked-in engine source', () => {
    const source = fs.readFileSync(path.resolve('openclaw/src/shared/pid-alive.ts'), 'utf8')
      .replace(/\r\n/g, '\n');
    expect(source).toContain(readPatchedIdentitySource().trim());
  });

  test('queries a successful self identity once across repeated lock operations', () => {
    const identity = loadPatchedIdentity();
    for (let index = 0; index < 100; index += 1) {
      expect(identity.getFileLockProcessStartTime(selfPid)).toBe(startedAt);
    }
    expect(identity.getPlatformProcessStartTime).toHaveBeenCalledExactlyOnceWith(selfPid);
  });

  test('does not cache a foreign PID that can be recycled', () => {
    const identity = loadPatchedIdentity();
    identity.getPlatformProcessStartTime.mockReturnValueOnce(startedAt).mockReturnValueOnce(startedAt + 1);
    expect(identity.getFileLockProcessStartTime(foreignPid)).toBe(startedAt);
    expect(identity.getFileLockProcessStartTime(foreignPid)).toBe(startedAt + 1);
    expect(identity.getPlatformProcessStartTime).toHaveBeenCalledTimes(2);
  });

  test('does not reuse the cached self identity for another process', () => {
    const identity = loadPatchedIdentity();
    expect(identity.getFileLockProcessStartTime(selfPid)).toBe(startedAt);
    identity.getPlatformProcessStartTime.mockReturnValueOnce(null);
    expect(identity.getFileLockProcessStartTime(foreignPid)).toBeNull();
    expect(identity.getFileLockProcessStartTime(selfPid)).toBe(startedAt);
    expect(identity.getPlatformProcessStartTime).toHaveBeenCalledTimes(2);
  });

  test('retries a failed self probe rather than caching an unknown identity', () => {
    const identity = loadPatchedIdentity();
    identity.getPlatformProcessStartTime.mockReturnValueOnce(null);
    expect(identity.getFileLockProcessStartTime(selfPid)).toBeNull();
    expect(identity.getFileLockProcessStartTime(selfPid)).toBe(startedAt);
    expect(identity.getFileLockProcessStartTime(selfPid)).toBe(startedAt);
    expect(identity.getPlatformProcessStartTime).toHaveBeenCalledTimes(2);
  });

  test('rejects invalid PIDs without probing', () => {
    const identity = loadPatchedIdentity();
    for (const pid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(identity.getFileLockProcessStartTime(pid)).toBeNull();
    }
    expect(identity.getPlatformProcessStartTime).not.toHaveBeenCalled();
  });

  test('preserves Darwin process queries', () => {
    const identity = loadPatchedIdentity(Platform.Darwin);
    expect(identity.getFileLockProcessStartTime(selfPid)).toBe(startedAt);
    expect(identity.getFileLockProcessStartTime(selfPid)).toBe(startedAt);
    expect(identity.getPlatformProcessStartTime).toHaveBeenCalledTimes(2);
  });

  test('preserves Linux procfs identity queries', () => {
    const identity = loadPatchedIdentity(Platform.Linux);
    expect(identity.getFileLockProcessStartTime(selfPid)).toBe(42);
    expect(identity.getFileLockProcessStartTime(selfPid)).toBe(42);
    expect(identity.getProcessStartTime).toHaveBeenCalledTimes(2);
    expect(identity.getPlatformProcessStartTime).not.toHaveBeenCalled();
  });

  test('keeps self identities scoped to a fresh runtime module', () => {
    const original = loadPatchedIdentity();
    expect(original.getFileLockProcessStartTime(selfPid)).toBe(startedAt);
    const replacement = loadPatchedIdentity();
    replacement.getPlatformProcessStartTime.mockReturnValueOnce(startedAt + 1);
    expect(replacement.getFileLockProcessStartTime(selfPid)).toBe(startedAt + 1);
    expect(replacement.getPlatformProcessStartTime).toHaveBeenCalledExactlyOnceWith(selfPid);
  });
});
