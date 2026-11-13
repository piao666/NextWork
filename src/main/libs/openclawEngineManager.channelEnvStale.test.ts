import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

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

import { OpenClawEngineManager } from './openclawEngineManager';

/**
 * 2026-11-12 补丁（B 腿）单测：登出态 spawn 的网关进程带着 OPENCLAW_SKIP_CHANNELS=1，
 * 重登后配置恢复非 lazy 渠道账号时 env 已脱节——只有换进程（重新 spawn）才能洗掉
 * SKIP 标志，config.set 热送达 / SIGUSR1 进程内重启都无效（1112 事故：钉钉 cron
 * run 成功、投递以「Invalid DingtalkConfig: clientId is required」全灭）。
 */
const makeManagerWithConfig = (channels: Record<string, { enabled?: boolean }>, spawnedSkip = true) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nwm-channel-env-stale-'));
  const configPath = path.join(dir, 'openclaw.json');
  fs.writeFileSync(configPath, JSON.stringify({ channels }));
  return {
    dir,
    manager: Object.assign(Object.create(OpenClawEngineManager.prototype), {
      configPath,
      gatewaySpawnedSkipChannels: spawnedSkip,
    }) as unknown as OpenClawEngineManager,
  };
};

describe('OpenClawEngineManager.gatewayChannelEnvStale (B 腿，1112 投递事故)', () => {
  const createdDirs: string[] = [];

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of createdDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('spawn 于 SKIP 态 + 当前配置启用非 lazy 渠道（钉钉）→ env 已过期，须换进程', () => {
    const { dir, manager } = makeManagerWithConfig({ 'dingtalk-connector': { enabled: true } });
    createdDirs.push(dir);
    expect(manager.gatewayChannelEnvStale()).toBe(true);
  });

  test('spawn 于 SKIP 态 + 同时启用 lazy（weixin）与非 lazy（钉钉）→ 已过期', () => {
    const { dir, manager } = makeManagerWithConfig({
      'openclaw-weixin': { enabled: true },
      'dingtalk-connector': { enabled: true },
    });
    createdDirs.push(dir);
    expect(manager.gatewayChannelEnvStale()).toBe(true);
  });

  test('spawn 于 SKIP 态 + 仅 lazy 渠道（weixin）→ 不过期：lazy 启动不受 SKIP 影响', () => {
    const { dir, manager } = makeManagerWithConfig({ 'openclaw-weixin': { enabled: true } });
    createdDirs.push(dir);
    expect(manager.gatewayChannelEnvStale()).toBe(false);
  });

  test('spawn 于 SKIP 态 + 渠道全部停用（仍登出态）→ 不过期：换进程无收益', () => {
    const { dir, manager } = makeManagerWithConfig({ 'dingtalk-connector': { enabled: false } });
    createdDirs.push(dir);
    expect(manager.gatewayChannelEnvStale()).toBe(false);
  });

  test('spawn 未带 SKIP → 即便配置要求非 lazy 渠道也不过期', () => {
    const { dir, manager } = makeManagerWithConfig({ 'dingtalk-connector': { enabled: true } }, false);
    createdDirs.push(dir);
    expect(manager.gatewayChannelEnvStale()).toBe(false);
  });

  test('配置读不出来 → fail-safe：按不过期处理，不额外触发硬重启', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nwm-channel-env-stale-'));
    createdDirs.push(dir);
    const manager = Object.assign(Object.create(OpenClawEngineManager.prototype), {
      configPath: path.join(dir, 'does-not-exist.json'),
      gatewaySpawnedSkipChannels: true,
    }) as unknown as OpenClawEngineManager;
    expect(manager.gatewayChannelEnvStale()).toBe(false);
  });
});
