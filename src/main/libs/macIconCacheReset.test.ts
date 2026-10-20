import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getPath: vi.fn(),
  getVersion: vi.fn(),
  isPackaged: true,
  execFile: vi.fn(),
  coworkLog: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {
    getPath: mocks.getPath,
    getVersion: mocks.getVersion,
    get isPackaged() {
      return mocks.isPackaged;
    },
  },
}));

vi.mock('child_process', () => ({
  execFile: mocks.execFile,
}));

vi.mock('./coworkLogger', () => ({
  coworkLog: mocks.coworkLog,
}));

import {
  MAC_ICON_CACHE_RESET_VERSION_FILE,
  planMacIconCacheReset,
  scheduleMacIconCacheReset,
} from './macIconCacheReset';

const originalPlatform = process.platform;

describe('macIconCacheReset', () => {
  let root: string;
  let userDataDir: string;
  let tempDir: string;
  let homeDir: string;
  /** DARWIN_USER_CACHE_DIR：与 "T" 同级的 "C"。 */
  let cacheDir: string;

  beforeEach(() => {
    mocks.getPath.mockReset();
    mocks.getVersion.mockReset();
    mocks.execFile.mockReset();
    mocks.coworkLog.mockReset();
    mocks.isPackaged = true;
    mocks.execFile.mockImplementation((_file: string, _args: string[], callback: () => void) => {
      callback();
    });

    root = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-icon-cache-test-'));
    userDataDir = path.join(root, 'userData');
    tempDir = path.join(root, 'T');
    homeDir = path.join(root, 'home');
    cacheDir = path.join(root, 'C');
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.mkdirSync(tempDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });

    mocks.getPath.mockImplementation((key: string) => {
      if (key === 'userData') return userDataDir;
      if (key === 'temp') return tempDir;
      if (key === 'home') return homeDir;
      throw new Error(`unexpected path key: ${key}`);
    });
    mocks.getVersion.mockReturnValue('1.0.4');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    fs.rmSync(root, { recursive: true, force: true });
  });

  const writeMarker = (version: string): void => {
    fs.writeFileSync(
      path.join(userDataDir, MAC_ICON_CACHE_RESET_VERSION_FILE),
      JSON.stringify({ version, resetAt: Date.now() }),
      'utf8',
    );
  };

  const seedIconCaches = (): string[] => {
    const dockCache = path.join(cacheDir, 'com.apple.dock.iconcache');
    const iconServices = path.join(cacheDir, 'com.apple.iconservices');
    const storeCache = path.join(homeDir, 'Library', 'Caches', 'com.apple.iconservices.store');
    fs.writeFileSync(dockCache, 'dock-cache');
    fs.mkdirSync(iconServices, { recursive: true });
    fs.writeFileSync(path.join(iconServices, 'store.db'), 'icon-services');
    fs.mkdirSync(path.dirname(storeCache), { recursive: true });
    fs.writeFileSync(storeCache, 'store');
    return [dockCache, iconServices, storeCache];
  };

  test('plans a reset only when the recorded version differs', () => {
    expect(planMacIconCacheReset().shouldReset).toBe(true);
    expect(planMacIconCacheReset().previousVersion).toBeNull();

    writeMarker('1.0.4');
    expect(planMacIconCacheReset().shouldReset).toBe(false);
    expect(planMacIconCacheReset().previousVersion).toBe('1.0.4');

    writeMarker('1.0.3');
    expect(planMacIconCacheReset().shouldReset).toBe(true);
  });

  test('clears every icon cache and restarts the Dock after an update', () => {
    writeMarker('1.0.3');
    const [dockCache, iconServices, storeCache] = seedIconCaches();

    scheduleMacIconCacheReset(planMacIconCacheReset());
    // 延迟执行：不能挤在冷启动关键路径上。
    expect(mocks.execFile).not.toHaveBeenCalled();
    vi.runAllTimers();

    expect(fs.existsSync(dockCache)).toBe(false);
    expect(fs.existsSync(iconServices)).toBe(false);
    expect(fs.existsSync(storeCache)).toBe(false);
    expect(mocks.execFile).toHaveBeenCalledWith('killall', ['Dock'], expect.any(Function));
    expect(
      JSON.parse(fs.readFileSync(path.join(userDataDir, MAC_ICON_CACHE_RESET_VERSION_FILE), 'utf8'))
        .version,
    ).toBe('1.0.4');
  });

  test('does nothing when the version did not change', () => {
    writeMarker('1.0.4');
    const [dockCache] = seedIconCaches();

    scheduleMacIconCacheReset(planMacIconCacheReset());
    vi.runAllTimers();

    expect(fs.existsSync(dockCache)).toBe(true);
  });

  test('skips unpackaged builds so a dev machine never loses its Dock', () => {
    mocks.isPackaged = false;
    const [dockCache] = seedIconCaches();

    scheduleMacIconCacheReset(planMacIconCacheReset());
    vi.runAllTimers();

    expect(fs.existsSync(dockCache)).toBe(true);
    expect(mocks.execFile).not.toHaveBeenCalled();
  });

  test('skips non-darwin platforms', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const [dockCache] = seedIconCaches();

    scheduleMacIconCacheReset(planMacIconCacheReset());
    vi.runAllTimers();

    expect(fs.existsSync(dockCache)).toBe(true);
    expect(mocks.execFile).not.toHaveBeenCalled();
  });

  test('keeps going when a cache file cannot be removed', () => {
    writeMarker('1.0.3');
    const [dockCache, iconServices] = seedIconCaches();
    const removeSpy = vi.spyOn(fs, 'rmSync').mockImplementationOnce(() => {
      throw new Error('EPERM');
    });
    try {
      scheduleMacIconCacheReset(planMacIconCacheReset());
      vi.runAllTimers();
    } finally {
      removeSpy.mockRestore();
    }

    // 第一个目标失败了，后面的照删，Dock 照样重启，标记照样写回 ——
    // 重复执行没有额外收益，不该让每次启动都重绘一次 Dock。
    expect(fs.existsSync(dockCache)).toBe(true);
    expect(fs.existsSync(iconServices)).toBe(false);
    expect(mocks.execFile).toHaveBeenCalled();
    expect(mocks.coworkLog).toHaveBeenCalledWith('WARN', expect.any(String), expect.stringContaining('EPERM'));
  });
});