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
