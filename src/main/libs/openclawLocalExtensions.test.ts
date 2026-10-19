import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const electronMock = vi.hoisted(() => ({
  appPath: '',
  userData: '',
  isPackaged: true,
}));

vi.mock('electron', () => ({
  app: {
    getAppPath: () => electronMock.appPath,
    getVersion: () => '0.3.1-test',
    getPath: (name: string) => (name === 'userData' ? electronMock.userData : electronMock.appPath),
    get isPackaged() {
      return electronMock.isPackaged;
    },
  },
}));

import {
  healBrokenThirdPartyExtensionDirs,
  syncBundledThirdPartyOpenClawExtensionsIntoThirdPartyDir,
  syncLocalOpenClawExtensionsIntoThirdPartyDir,
} from './openclawLocalExtensions';

let tmpDir: string;
let originalResourcesPath: string | undefined;

const writePlugin = (baseDir: string, id: string, marker: string): void => {
  const pluginDir = path.join(baseDir, id);
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'openclaw.plugin.json'), JSON.stringify({ id }), 'utf8');
  fs.writeFileSync(path.join(pluginDir, 'package.json'), JSON.stringify({
    openclaw: { extensions: ['./index.js'] },
  }), 'utf8');
  fs.writeFileSync(path.join(pluginDir, 'index.js'), marker, 'utf8');
};

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-local-extensions-'));
  originalResourcesPath = process.resourcesPath;
  electronMock.appPath = path.join(tmpDir, 'app');
  electronMock.userData = path.join(tmpDir, 'user-data');
  electronMock.isPackaged = true;
  Object.defineProperty(process, 'resourcesPath', {
    value: path.join(tmpDir, 'resources'),
    configurable: true,
  });
});

afterEach(() => {
  Object.defineProperty(process, 'resourcesPath', {
    value: originalResourcesPath,
    configurable: true,
  });
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('OpenClaw local extension syncing', () => {
  test('refreshes packaged bundled third-party extensions into userData without stale files', async () => {
    const bundledDir = path.join(process.resourcesPath, 'cfmind', 'third-party-extensions');
    const targetDir = path.join(electronMock.userData, 'third-party-extensions', 'lobster-media-generation');
    writePlugin(bundledDir, 'lobster-media-generation', 'new media plugin');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'index.js'), 'old media plugin', 'utf8');
    fs.writeFileSync(path.join(targetDir, 'old-tool.js'), 'stale file', 'utf8');

    const result = await syncBundledThirdPartyOpenClawExtensionsIntoThirdPartyDir();

    expect(result.copied).toEqual(['lobster-media-generation']);
    expect(fs.readFileSync(path.join(targetDir, 'index.js'), 'utf8')).toBe('new media plugin');
    expect(fs.existsSync(path.join(targetDir, 'old-tool.js'))).toBe(false);
  });

  test('skips bundled extension copying when the runtime build is unchanged', async () => {
    const runtimeRoot = path.join(process.resourcesPath, 'cfmind');
    const bundledDir = path.join(runtimeRoot, 'third-party-extensions');
    writePlugin(bundledDir, 'lobster-media-generation', 'new media plugin');
    fs.writeFileSync(path.join(runtimeRoot, 'runtime-build-info.json'), '{"version":"test"}', 'utf8');

    expect((await syncBundledThirdPartyOpenClawExtensionsIntoThirdPartyDir()).copied).toEqual(['lobster-media-generation']);
    expect((await syncBundledThirdPartyOpenClawExtensionsIntoThirdPartyDir()).copied).toEqual([]);
  });

  test('mirrors local development extensions into userData without stale files', () => {
    electronMock.isPackaged = false;
    const sourceDir = path.join(electronMock.appPath, 'openclaw-extensions');
    const targetDir = path.join(electronMock.userData, 'third-party-extensions', 'lobster-media-generation');
    writePlugin(sourceDir, 'lobster-media-generation', 'new local media plugin');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'index.js'), 'old local media plugin', 'utf8');
    fs.writeFileSync(path.join(targetDir, 'legacy-tool.js'), 'stale file', 'utf8');

    const result = syncLocalOpenClawExtensionsIntoThirdPartyDir();

    expect(result.copied).toEqual(['lobster-media-generation']);
    expect(fs.readFileSync(path.join(targetDir, 'index.js'), 'utf8')).toBe('new local media plugin');
    expect(fs.existsSync(path.join(targetDir, 'legacy-tool.js'))).toBe(false);
  });

  test('heals a bundled plugin dir left incomplete by an interrupted copy', () => {
    // Simulate the failure mode seen on the low-end machine: rm+recopy was
    // interrupted, leaving a dir with payload but no manifest → the gateway would
    // reject openclaw.json as invalid before startup could complete.
    const bundledDir = path.join(process.resourcesPath, 'cfmind', 'third-party-extensions');
    const targetDir = path.join(electronMock.userData, 'third-party-extensions', 'lobster-media-generation');
    writePlugin(bundledDir, 'lobster-media-generation', 'bundled media plugin');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'index.js'), 'untouched payload', 'utf8');
    fs.writeFileSync(path.join(targetDir, 'legacy-tool.js'), 'pre-existing user file', 'utf8');

    const healed = healBrokenThirdPartyExtensionDirs();

    expect(healed).toEqual(['lobster-media-generation']);
    // Manifest and package.json restored from source…
    expect(JSON.parse(fs.readFileSync(path.join(targetDir, 'openclaw.plugin.json'), 'utf8')).id)
      .toBe('lobster-media-generation');
    // …payload backfilled only if missing, existing files never clobbered…
    expect(fs.readFileSync(path.join(targetDir, 'index.js'), 'utf8')).toBe('untouched payload');
    // …and pre-existing files are never deleted.
    expect(fs.readFileSync(path.join(targetDir, 'legacy-tool.js'), 'utf8')).toBe('pre-existing user file');
  });

  test('heals a dir whose manifest survived but a declared entry file is gone', () => {
    // 2026-10-15 线上事故的精确形态：双向同步中断后 openclaw-lark 的 manifest 与
    // index.js 都在，唯独 setup-entry.js 没了。引擎报
    // `setup entry not found: setup-entry.js` 并把整份 openclaw.json 判为 invalid，
    // 网关拒绝启动。旧判据只看 openclaw.plugin.json 在不在 → 直接跳过、自愈失效。
    const bundledDir = path.join(process.resourcesPath, 'cfmind', 'third-party-extensions');
    const sourcePluginDir = path.join(bundledDir, 'openclaw-lark');
    const manifest = JSON.stringify({ id: 'openclaw-lark' });
    const pluginPackageJson = JSON.stringify({
      openclaw: { extensions: ['./index.js'], setupEntry: './setup-entry.js' },
    });
    fs.mkdirSync(sourcePluginDir, { recursive: true });
    fs.writeFileSync(path.join(sourcePluginDir, 'openclaw.plugin.json'), manifest, 'utf8');
    fs.writeFileSync(path.join(sourcePluginDir, 'package.json'), pluginPackageJson, 'utf8');
    fs.writeFileSync(path.join(sourcePluginDir, 'index.js'), 'lark entry', 'utf8');
    fs.writeFileSync(path.join(sourcePluginDir, 'setup-entry.js'), 'lark setup entry', 'utf8');

    const targetPluginDir = path.join(electronMock.userData, 'third-party-extensions', 'openclaw-lark');
    fs.mkdirSync(targetPluginDir, { recursive: true });
    fs.writeFileSync(path.join(targetPluginDir, 'openclaw.plugin.json'), manifest, 'utf8');
    fs.writeFileSync(path.join(targetPluginDir, 'package.json'), pluginPackageJson, 'utf8');
    fs.writeFileSync(path.join(targetPluginDir, 'index.js'), 'lark entry', 'utf8');

    const healed = healBrokenThirdPartyExtensionDirs();

    expect(healed).toEqual(['openclaw-lark']);
    expect(fs.readFileSync(path.join(targetPluginDir, 'setup-entry.js'), 'utf8')).toBe('lark setup entry');
    // Existing files stay untouched — a heal never rewrites what is already there.
    expect(fs.readFileSync(path.join(targetPluginDir, 'index.js'), 'utf8')).toBe('lark entry');
  });

  test('heal is a no-op when every declared entry of every bundled plugin is present', () => {
    const bundledDir = path.join(process.resourcesPath, 'cfmind', 'third-party-extensions');
    const sourcePluginDir = path.join(bundledDir, 'lark-like');
    fs.mkdirSync(sourcePluginDir, { recursive: true });
    fs.writeFileSync(path.join(sourcePluginDir, 'openclaw.plugin.json'), JSON.stringify({ id: 'lark-like' }), 'utf8');
    fs.writeFileSync(path.join(sourcePluginDir, 'package.json'), JSON.stringify({
      openclaw: { extensions: ['./index.js'], setupEntry: './setup-entry.js' },
    }), 'utf8');
    fs.writeFileSync(path.join(sourcePluginDir, 'index.js'), 'entry', 'utf8');
    fs.writeFileSync(path.join(sourcePluginDir, 'setup-entry.js'), 'setup entry', 'utf8');
    // Complete mirror already in place, including both declared entries.
    fs.cpSync(bundledDir, path.join(electronMock.userData, 'third-party-extensions'), { recursive: true });

    expect(healBrokenThirdPartyExtensionDirs()).toEqual([]);
  });

  test('heal is a no-op when all bundled plugin dirs are complete', () => {
    const bundledDir = path.join(process.resourcesPath, 'cfmind', 'third-party-extensions');
    const targetDir = path.join(electronMock.userData, 'third-party-extensions');
    writePlugin(bundledDir, 'lobster-media-generation', 'bundled media plugin');
    writePlugin(bundledDir, 'mcp-bridge', 'bundled bridge');
    // Complete mirror already in place.
    fs.cpSync(bundledDir, targetDir, { recursive: true });

    const healed = healBrokenThirdPartyExtensionDirs();

    expect(healed).toEqual([]);
  });

  test('skips re-copying local extensions when the target is already up to date', () => {
    electronMock.isPackaged = false;
    const sourceDir = path.join(electronMock.appPath, 'openclaw-extensions');
    const targetDir = path.join(electronMock.userData, 'third-party-extensions');
    writePlugin(sourceDir, 'lobster-media-generation', 'media plugin v1');
    // Simulate the state left by the previous launch: target mirrored with
    // equal-or-newer mtimes (copyFileSync stamps the target fresh).
    fs.cpSync(sourceDir, targetDir, { recursive: true });

    const first = syncLocalOpenClawExtensionsIntoThirdPartyDir();
    // Source files now have older mtimes than the target copies → skip.
    expect(first.copied).toEqual([]);
  });

  test('re-copies a local extension when the source changed since the last sync', () => {
    electronMock.isPackaged = false;
    const sourceDir = path.join(electronMock.appPath, 'openclaw-extensions');
    const targetDir = path.join(electronMock.userData, 'third-party-extensions');
    writePlugin(sourceDir, 'lobster-media-generation', 'media plugin v1');
    fs.cpSync(sourceDir, targetDir, { recursive: true });

    // Developer edits index.js after the last sync → source mtime becomes newer.
    const future = new Date(Date.now() + 5_000);
    fs.utimesSync(path.join(sourceDir, 'lobster-media-generation', 'index.js'), future, future);

    const second = syncLocalOpenClawExtensionsIntoThirdPartyDir();
    expect(second.copied).toEqual(['lobster-media-generation']);
    expect(fs.readFileSync(path.join(targetDir, 'lobster-media-generation', 'index.js'), 'utf8'))
      .toBe('media plugin v1');
  });
});
