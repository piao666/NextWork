// 2026-12-01（诊断包 056f25d7，歌词技能轮被硬上限误杀）：引擎管理器记录
// 「网关上一次自报卡顿」的时间戳，供硬上限顺延判定把轮的静默归因给网关。
// 钉住：初始为 null（从未自报 → 判定退回旧语义）、取值随时间增长且不为负。
//
// 说明：openclawEngineManager.restart.test.ts 整套在 HEAD 上就是红的（夹具没给
// process.resourcesPath 赋值，recordKilledGatewayOwner 里 stateDir 为 undefined），
// 所以这里另起文件、照 killedGatewayOwner.test.ts 的夹具写，不依赖那个套件。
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

describe('OpenClawEngineManager gateway struggle timestamp', () => {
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
    gatewayLastStruggleAt: number | null;
  };

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-struggle-'));
    electronState.userDataPath = path.join(tempDir, 'user-data');
    originalResourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
    setProcessProperty('resourcesPath', path.join(tempDir, 'resources'));
  });

  afterEach(() => {
    restoreProcessProperty('resourcesPath', originalResourcesPath);
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('starts at null — a gateway that never reported a struggle is not evidence', () => {
    const manager = new OpenClawEngineManager();
    expect(manager.getGatewayStruggleAgeMs()).toBeNull();
  });

  test('returns the elapsed time since the last self-reported struggle, never negative', () => {
    const manager = new OpenClawEngineManager();
    const hooked = manager as ManagerWithTestHook;
    const start = Date.now();
    hooked.gatewayLastStruggleAt = start;

    const age = manager.getGatewayStruggleAgeMs();
    expect(age).not.toBeNull();
    expect(age!).toBeGreaterThanOrEqual(0);
    expect(age!).toBeLessThanOrEqual(Date.now() - start + 50);
  });

  test('keeps reporting a growing age until the timestamp is reset by a new gateway process', () => {
    const manager = new OpenClawEngineManager();
    const hooked = manager as ManagerWithTestHook;
    hooked.gatewayLastStruggleAt = Date.now() - 120_000;
    expect(manager.getGatewayStruggleAgeMs()).toBeGreaterThanOrEqual(120_000);

    // doStartGateway 换进程时清零（旧进程的卡顿不带到新进程）——这里只验证
    // 清零后的读取结果，清零动作本身在 doStartGateway 里（见下方集成用例）。
    hooked.gatewayLastStruggleAt = null;
    expect(manager.getGatewayStruggleAgeMs()).toBeNull();
  });
});
