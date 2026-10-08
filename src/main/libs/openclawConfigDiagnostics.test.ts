import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { DiagnosticPathKind, inspectOpenClawConfigLock, logOpenClawConfigLockDiagnostics } from './openclawConfigDiagnostics';

// Windows 上 `process.kill` 的 EPERM 只是「问不出来」，不等于活着：processLiveness
// 会拿 pid 去问一次 tasklist 复核（见该文件开头的长注释）。测试必须把这层拦下来，
// 否则 EPERM 那条用例会把假 pid 1234567 真送去问系统 —— 它当然不在，断言在 win32 上
// 必红。默认转发真实实现，只有显式设置返回值时才替代。
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) };
});

let tempDir: string;
let configPath: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-lock-diagnostics-'));
  configPath = path.join(tempDir, 'openclaw.json');
  fs.writeFileSync(configPath, '{"apiKey":"must-not-be-logged"}');
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('read-only config lock diagnostics', () => {
  test('reports a live owner and reclaim metadata without reading config contents', () => {
    const payload = JSON.stringify({ pid: process.pid, createdAt: '2026-09-08T00:00:00Z', startTime: 1234, secret: 'private' });
    fs.writeFileSync(`${configPath}.lock`, payload);
    fs.mkdirSync(`${configPath}.lock.reclaim`);
    const snapshot = inspectOpenClawConfigLock(configPath);
    expect(snapshot.lock).toMatchObject({
      kind: DiagnosticPathKind.File, ownerPid: process.pid, ownerAlive: true,
      ownerIsApp: true, ownerStartTime: 1234, ownerCreatedAt: '2026-09-08T00:00:00.000Z',
    });
    expect(snapshot.reclaim.kind).toBe(DiagnosticPathKind.Directory);
    expect(JSON.stringify(snapshot)).not.toMatch(/must-not-be-logged|private/);
    expect(fs.readFileSync(`${configPath}.lock`, 'utf8')).toBe(payload);
    expect(fs.existsSync(`${configPath}.lock.reclaim`)).toBe(true);
  });

  test('distinguishes dead and permission-protected owners without removing either lock', () => {
    fs.writeFileSync(`${configPath}.lock`, JSON.stringify({ pid: 1234567 }));
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error(), { code: 'ESRCH' }); });
    expect(inspectOpenClawConfigLock(configPath).lock).toMatchObject({ ownerAlive: false });
    // 权限保护的 pid：EPERM 之后 tasklist 列出的是本会话里的进程 → 判活着。
    vi.mocked(execFileSync).mockReturnValue('"node.exe","1234567","Console","1","1,234 K"\r\n');
    kill.mockImplementation(() => { throw Object.assign(new Error(), { code: 'EPERM' }); });
    expect(inspectOpenClawConfigLock(configPath).lock).toMatchObject({ ownerAlive: true });
    expect(fs.existsSync(`${configPath}.lock`)).toBe(true);
  });

  test.each(['', '{partial', 'x'.repeat(5_000)])('retains malformed or oversized locks', payload => {
    fs.writeFileSync(`${configPath}.lock`, payload);
    expect(inspectOpenClawConfigLock(configPath).lock).toMatchObject({ payloadReadable: false });
    expect(fs.readFileSync(`${configPath}.lock`, 'utf8')).toBe(payload);
  });

  test('skips routine logging without a lock but records missing locks on failure', () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    logOpenClawConfigLockDiagnostics(configPath, 'managed-write', true);
    expect(log).not.toHaveBeenCalled();
    logOpenClawConfigLockDiagnostics(configPath, 'migration-failure');
    expect(log).toHaveBeenCalledWith(expect.stringContaining(DiagnosticPathKind.Missing));
  });
});
