// 2026-11-25（诊断包 533ca878）：main 杀网关后必须把 { pid, killedAtMs } 落到
// 引擎 state 目录的 killed-gateway-owners.json，新网关的收据恢复据此把旧网关
// run 残留直接判死（与 openclaw/src/cron/store/run-receipt-store.ts 共享约定）。
// 钉住：落盘位置与格式、同 pid 只留最新、超 48h 旧条目丢弃、截到 16 条、
// 无效 pid 不写、坏文件不炸。
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const electronState = vi.hoisted(() => ({
  appPath: process.cwd(),
  isPackaged: true,
  userDataPath: process.cwd(),
}));

vi.mock('electron', () => ({
  app: {
    getAppPath: () => electronState.appPath,
    getPath: () => electronState.userDataPath,
    get isPackaged() {
      return electronState.isPackaged;
    },
  },
  utilityProcess: {
    fork: vi.fn(),
  },
}));

import { OpenClawEngineManager } from './openclawEngineManager';

describe('OpenClawEngineManager killed-gateway-owner ledger', () => {
  let tempDir: string;
  let originalResourcesPath: PropertyDescriptor | undefined;

  const setProcessProperty = (key: 'platform' | 'resourcesPath', value: string): void => {
    Object.defineProperty(process, key, {
      configurable: true,
      enumerable: true,
      value,
    });
  };

  const restoreProcessProperty = (
    key: 'platform' | 'resourcesPath',
    descriptor: PropertyDescriptor | undefined,
  ): void => {
    if (descriptor) {
      Object.defineProperty(process, key, descriptor);
    } else {
      delete (process as NodeJS.Process & { resourcesPath?: string })[key];
    }
  };

  type ManagerWithTestHook = OpenClawEngineManager & {
    recordKilledGatewayOwner(pid: number | undefined): void;
  };

  const callRecord = (manager: OpenClawEngineManager, pid: number | undefined): void =>
    (manager as ManagerWithTestHook).recordKilledGatewayOwner(pid);

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-killed-owner-'));
    electronState.userDataPath = path.join(tempDir, 'user-data');
    originalResourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
    setProcessProperty('resourcesPath', path.join(tempDir, 'resources'));
  });

  afterEach(() => {
    restoreProcessProperty('resourcesPath', originalResourcesPath);
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const resolveLedgerPath = (manager: OpenClawEngineManager): string =>
    path.join(manager.getStateDir(), 'state', 'killed-gateway-owners.json');

  test('writes { pid, killedAtMs } into the engine state dir when a gateway pid dies', () => {
    const manager = new OpenClawEngineManager();
    callRecord(manager, 4242);

    const ledgerPath = resolveLedgerPath(manager);
    expect(fs.existsSync(ledgerPath)).toBe(true);
    const entries = JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) as Array<{ pid: number; killedAtMs: number }>;
    expect(entries).toHaveLength(1);
    expect(entries[0].pid).toBe(4242);
    expect(entries[0].killedAtMs).toBeGreaterThan(0);
  });

  test('keeps only the newest kill time per pid and drops entries older than 48h', () => {
    const manager = new OpenClawEngineManager();
    const ledgerPath = resolveLedgerPath(manager);
    const now = Date.now();
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    fs.writeFileSync(ledgerPath, JSON.stringify([
      { pid: 4242, killedAtMs: now - 60_000 },
      { pid: 5151, killedAtMs: now - 49 * 60 * 60_000 },
    ]), 'utf8');

    callRecord(manager, 4242);

    const entries = JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) as Array<{ pid: number; killedAtMs: number }>;
    expect(entries.map((entry) => entry.pid)).toEqual([4242]);
    expect(entries[0].killedAtMs).toBeGreaterThanOrEqual(now);
  });

  test('caps the ledger at 16 newest entries', () => {
    const manager = new OpenClawEngineManager();
    for (let pid = 1; pid <= 20; pid += 1) {
      callRecord(manager, 1000 + pid);
    }

    const entries = JSON.parse(fs.readFileSync(resolveLedgerPath(manager), 'utf8')) as Array<{ pid: number; killedAtMs: number }>;
    expect(entries).toHaveLength(16);
    // 最旧的（1001/1002…1004）被截掉，最新的 20 条里留 16 条。
    expect(entries.map((entry) => entry.pid).includes(1001)).toBe(false);
    expect(entries.map((entry) => entry.pid).includes(1020)).toBe(true);
  });

  test('ignores invalid pids without touching the ledger', () => {
    const manager = new OpenClawEngineManager();
    callRecord(manager, undefined);
    callRecord(manager, 0);
    callRecord(manager, -7);

    expect(fs.existsSync(resolveLedgerPath(manager))).toBe(false);
  });

  test('recovers from a corrupt ledger file by starting fresh', () => {
    const manager = new OpenClawEngineManager();
    const ledgerPath = resolveLedgerPath(manager);
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    fs.writeFileSync(ledgerPath, '{not-json', 'utf8');

    callRecord(manager, 4242);

    const entries = JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) as Array<{ pid: number; killedAtMs: number }>;
    expect(entries).toEqual([{ pid: 4242, killedAtMs: expect.any(Number) }]);
  });
});
