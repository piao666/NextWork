import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  APP_UPDATE_INSTALL_ATTEMPT_LIMIT,
  APP_UPDATE_INSTALL_FILE_ERROR,
  APP_UPDATE_INSTALL_NO_EFFECT_ERROR,
  APP_UPDATE_INSTALL_NOT_FOUND_ERROR,
  APP_UPDATE_INSTALL_NOT_READY_ERROR,
  APP_UPDATE_MARKER_DETAIL_SEPARATOR,
  APP_UPDATE_URL_UNTRUSTED_ERROR,
  type AppUpdateInfo,
  AppUpdateSource,
  AppUpdateStatus,
} from '../../shared/appUpdate/constants';
import type { SqliteStore } from '../sqliteStore';
import { WINDOWS_INSTALLER_URL_POLICY_VERSION } from './appUpdateUrlPolicy';

const mocks = vi.hoisted(() => ({
  getPath: vi.fn(),
  getVersion: vi.fn(),
  fetch: vi.fn(),
  downloadUpdate: vi.fn(),
  installUpdate: vi.fn(),
  cancelActiveDownload: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {
    getPath: mocks.getPath,
    getVersion: mocks.getVersion,
  },
  BrowserWindow: {
    getAllWindows: () => [],
  },
  session: {
    defaultSession: {
      fetch: mocks.fetch,
    },
  },
}));

vi.mock('./appUpdateInstaller', () => ({
  cancelActiveDownload: mocks.cancelActiveDownload,
  downloadUpdate: mocks.downloadUpdate,
  installUpdate: mocks.installUpdate,
}));

vi.mock('./endpoints', () => ({
  getUpdateCheckUrl: () => 'https://updates.example.com/auto',
  getManualUpdateCheckUrl: () => 'https://updates.example.com/manual',
  getFallbackDownloadUrl: () => 'https://updates.example.com/download-list',
}));

vi.mock('./keyfromAttribution', () => ({
  getKeyfromAttribution: () => ({ firstKeyfrom: 'none', latestKeyfrom: 'none' }),
}));

import { APP_UPDATE_READY_FILE_KEY_PREFIX, AppUpdateCoordinator } from './appUpdateCoordinator';

const READY_VERSION = '2.0.0';
/** 与 beforeEach 里 `mocks.getVersion` 的返回值保持一致。 */
const CURRENT_APP_VERSION = '1.0.0';

function createStoreStub(): SqliteStore {
  const map = new Map<string, unknown>();
  return {
    get: (key: string) => map.get(key),
    set: (key: string, value: unknown) => {
      map.set(key, value);
    },
    delete: (key: string) => {
      map.delete(key);
    },
  } as unknown as SqliteStore;
}

function readyFileStoreKey(source: AppUpdateSource): string {
  return `${APP_UPDATE_READY_FILE_KEY_PREFIX}:${source}`;
}

function seedReadyFile(store: SqliteStore, updatesDir: string, source: AppUpdateSource): string {
  return seedReadyFileWithUrl(
    store,
    updatesDir,
    source,
    `https://updates.example.com/nextwork-${READY_VERSION}.exe`,
  );
}

function seedReadyFileWithUrl(
  store: SqliteStore,
  updatesDir: string,
  source: AppUpdateSource,
  url: string,
  // 默认模拟「本版本运行期间下载的包」（restore 会放行的那一类）。
  downloadedFromVersion: string = CURRENT_APP_VERSION,
): string {
  fs.mkdirSync(updatesDir, { recursive: true });
  const extension = process.platform === 'darwin' ? '.dmg' : '.exe';
  const filePath = path.join(updatesDir, `nextwork-update-${source}-1${extension}`);
  const bytes = 'installer-bytes';
  fs.writeFileSync(filePath, bytes);
  const fileHash = crypto.createHash('sha256').update(bytes).digest('hex');
  store.set(readyFileStoreKey(source), {
    version: READY_VERSION,
    filePath,
    fileHash,
    downloadedFromVersion,
    info: {
      latestVersion: READY_VERSION,
      date: '2026-06-10',
      changeLog: {
        zh: { title: '', content: [] },
        en: { title: '', content: [] },
      },
      url,
    },
    windowsInstallerUrlPolicyReceipt: {
      policyVersion: WINDOWS_INSTALLER_URL_POLICY_VERSION,
      inputOrigin: 'https://updates.example.com',
      finalOrigin: 'https://updates.example.com',
    },
  });
  return filePath;
}

describe('AppUpdateCoordinator', () => {
  const originalPlatform = process.platform;
  let tmpDir: string;
  let updatesDir: string;

  beforeEach(() => {
    mocks.getPath.mockReset();
    mocks.getVersion.mockReset();
    mocks.fetch.mockReset();
    mocks.downloadUpdate.mockReset();
    mocks.installUpdate.mockReset();
    mocks.cancelActiveDownload.mockReset();

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-update-test-'));
    updatesDir = path.join(tmpDir, 'updates');
    mocks.getPath.mockReturnValue(tmpDir);
    mocks.getVersion.mockReturnValue(CURRENT_APP_VERSION);
    mocks.cancelActiveDownload.mockReturnValue(false);
    delete process.env.NEXTWORK_UPDATE_CURRENT_VERSION;
    delete process.env.LOBSTERAI_UPDATE_CURRENT_VERSION;
  });

  afterEach(() => {
    delete process.env.NEXTWORK_UPDATE_CURRENT_VERSION;
    delete process.env.LOBSTERAI_UPDATE_CURRENT_VERSION;
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('rejects an API-supplied insecure Windows installer URL with a stable error', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          value: {
            version: READY_VERSION,
            windowsX64: {
              url: 'http://downloads.example/LobsterAI.exe',
            },
          },
        },
      }),
    });
    const coordinator = new AppUpdateCoordinator(createStoreStub());

    const result = await coordinator.checkNow({ manual: true });

    expect(result.success).toBe(false);
    expect(result.error).toBe(APP_UPDATE_URL_UNTRUSTED_ERROR);
    expect(result.state.info).toBeNull();
    expect(result.state.errorMessage).toBe(APP_UPDATE_URL_UNTRUSTED_ERROR);
    expect(JSON.stringify(result.state)).not.toContain('downloads.example');
    expect(mocks.downloadUpdate).not.toHaveBeenCalled();
  });

  test('accepts a changing HTTPS CDN without passing a fixed origin allowlist', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const installerUrl = `https://replacement-cdn.example.net/LobsterAI-${READY_VERSION}.exe`;
    const downloadedFile = path.join(updatesDir, 'nextwork-update-auto-1.exe');
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          value: {
            version: READY_VERSION,
            windowsX64: { url: installerUrl },
          },
        },
      }),
    });
    mocks.downloadUpdate.mockImplementation(async () => {
      fs.mkdirSync(updatesDir, { recursive: true });
      fs.writeFileSync(downloadedFile, 'installer-bytes');
      return {
        filePath: downloadedFile,
        windowsInstallerUrlPolicyReceipt: {
          policyVersion: WINDOWS_INSTALLER_URL_POLICY_VERSION,
          inputOrigin: 'https://replacement-cdn.example.net',
          finalOrigin: 'https://replacement-cdn.example.net',
        },
      };
    });
    const coordinator = new AppUpdateCoordinator(createStoreStub());

    const result = await coordinator.checkNow();

    expect(result.success).toBe(true);
    expect(result.state.status).toBe(AppUpdateStatus.Ready);
    expect(mocks.downloadUpdate).toHaveBeenCalledWith(
      installerUrl,
      AppUpdateSource.Auto,
      expect.any(Function),
    );
  });

  test('uses only the fixed download page when the Windows API omits an installer URL', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          value: {
            version: READY_VERSION,
          },
        },
      }),
    });
    const coordinator = new AppUpdateCoordinator(createStoreStub());

    const result = await coordinator.checkNow({ manual: true });

    expect(result.success).toBe(true);
    expect(result.state.status).toBe(AppUpdateStatus.Available);
    expect(result.state.info?.url).toBe('https://updates.example.com/download-list');
    expect(mocks.downloadUpdate).not.toHaveBeenCalled();
  });

  test('accepts a Windows download landing page instead of failing the check', async () => {
    // 2026-11-04：测试服把 3.0.0 的 windowsX64 指到 /download-list 落地页，
    // 安装包传输层校验判 invalid-extension 抛错，整次检查失败，用户看不到新版本。
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const landingPageUrl = 'https://konikoni-test.zoellent.com/download-list';
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          value: {
            version: READY_VERSION,
            windowsX64: { url: landingPageUrl },
          },
        },
      }),
    });
    const coordinator = new AppUpdateCoordinator(createStoreStub());

    const result = await coordinator.checkNow({ manual: true });

    expect(result.success).toBe(true);
    expect(result.state.status).toBe(AppUpdateStatus.Available);
    expect(result.state.info?.url).toBe(landingPageUrl);
    expect(mocks.downloadUpdate).not.toHaveBeenCalled();
  });

  test('does not restore a persisted Windows installer from an untrusted source', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    const filePath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const stored = store.get<{
      info: AppUpdateInfo;
    }>(readyFileStoreKey(AppUpdateSource.Auto));
    if (!stored) {
      throw new Error('test fixture was not persisted');
    }
    stored.info.url = 'http://downloads.example/LobsterAI.exe';
    store.set(readyFileStoreKey(AppUpdateSource.Auto), stored);

    const coordinator = new AppUpdateCoordinator(store);

    expect(coordinator.getState().status).toBe(AppUpdateStatus.Idle);
    expect(store.get(readyFileStoreKey(AppUpdateSource.Auto))).toBeUndefined();
    await vi.waitFor(() => {
      expect(fs.existsSync(filePath)).toBe(false);
    });
  });

  test('does not restore a legacy Windows cache without a policy receipt', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    const filePath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const stored = store.get<Record<string, unknown>>(
      readyFileStoreKey(AppUpdateSource.Auto),
    );
    if (!stored) {
      throw new Error('test fixture was not persisted');
    }
    delete stored.windowsInstallerUrlPolicyReceipt;
    store.set(readyFileStoreKey(AppUpdateSource.Auto), stored);

    const coordinator = new AppUpdateCoordinator(store);

    expect(coordinator.getState().status).toBe(AppUpdateStatus.Idle);
    expect(store.get(readyFileStoreKey(AppUpdateSource.Auto))).toBeUndefined();
    await vi.waitFor(() => {
      expect(fs.existsSync(filePath)).toBe(false);
    });
  });

  test('does not restore a cache whose recorded final origin differs from its input', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    const filePath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const stored = store.get<{
      windowsInstallerUrlPolicyReceipt: {
        policyVersion: typeof WINDOWS_INSTALLER_URL_POLICY_VERSION;
        inputOrigin: string;
        finalOrigin: string;
      };
    }>(readyFileStoreKey(AppUpdateSource.Auto));
    if (!stored) {
      throw new Error('test fixture was not persisted');
    }
    stored.windowsInstallerUrlPolicyReceipt.finalOrigin =
      'https://object-storage.example.org';
    store.set(readyFileStoreKey(AppUpdateSource.Auto), stored);

    const coordinator = new AppUpdateCoordinator(store);

    expect(coordinator.getState().status).toBe(AppUpdateStatus.Idle);
    expect(store.get(readyFileStoreKey(AppUpdateSource.Auto))).toBeUndefined();
    await vi.waitFor(() => {
      expect(fs.existsSync(filePath)).toBe(false);
    });
  });

  test('never deletes or restores a persisted ready path outside the update cache', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    const cachedPath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const outsidePath = path.join(tmpDir, 'important-user-file.exe');
    const outsideBytes = 'must-not-delete';
    fs.writeFileSync(outsidePath, outsideBytes);
    const stored = store.get<Record<string, unknown>>(
      readyFileStoreKey(AppUpdateSource.Auto),
    );
    if (!stored) {
      throw new Error('test fixture was not persisted');
    }
    stored.filePath = outsidePath;
    stored.fileHash = crypto.createHash('sha256').update(outsideBytes).digest('hex');
    store.set(readyFileStoreKey(AppUpdateSource.Auto), stored);

    const coordinator = new AppUpdateCoordinator(store);

    expect(coordinator.getState().status).toBe(AppUpdateStatus.Idle);
    expect(fs.readFileSync(outsidePath, 'utf8')).toBe(outsideBytes);
    expect(store.get(readyFileStoreKey(AppUpdateSource.Auto))).toBeUndefined();
    await vi.waitFor(() => {
      expect(fs.existsSync(cachedPath)).toBe(false);
    });
  });

  test('does not restore a symlinked Windows installer from the update cache', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    fs.mkdirSync(updatesDir, { recursive: true });
    const targetPath = path.join(tmpDir, 'symlink-target.exe');
    const symlinkPath = path.join(updatesDir, 'nextwork-update-auto-2.exe');
    const targetBytes = 'symlink-target';
    fs.writeFileSync(targetPath, targetBytes);
    // Windows 上真正创建文件符号链接需要 SeCreateSymbolicLinkPrivilege，普通
    // 账户只会拿到 EPERM，测试就没法在开发机上跑。这里要喂给生产的其实只有
    // 一个输入事实——"缓存里的安装包是个符号链接"——所以把 lstatSync 的结果
    // 钉死，比真去创建链接更贴合被测条件，也不依赖平台权限。
    fs.copyFileSync(targetPath, symlinkPath);
    const realLstatSync = fs.lstatSync as unknown as (target: fs.PathLike) => fs.Stats;
    vi.spyOn(fs, 'lstatSync').mockImplementation(((target: fs.PathLike) => {
      if (path.resolve(String(target)) === path.resolve(symlinkPath)) {
        return {
          isFile: () => true,
          isSymbolicLink: () => true,
          size: targetBytes.length,
        } as fs.Stats;
      }
      return realLstatSync(target);
    }) as never);
    store.set(readyFileStoreKey(AppUpdateSource.Auto), {
      version: READY_VERSION,
      filePath: symlinkPath,
      fileHash: crypto.createHash('sha256').update(targetBytes).digest('hex'),
      info: {
        latestVersion: READY_VERSION,
        date: '',
        changeLog: {
          zh: { title: '', content: [] },
          en: { title: '', content: [] },
        },
        url: `https://updates.example.com/nextwork-${READY_VERSION}.exe`,
      },
      windowsInstallerUrlPolicyReceipt: {
        policyVersion: WINDOWS_INSTALLER_URL_POLICY_VERSION,
        inputOrigin: 'https://updates.example.com',
        finalOrigin: 'https://updates.example.com',
      },
    });

    const coordinator = new AppUpdateCoordinator(store);

    expect(coordinator.getState().status).toBe(AppUpdateStatus.Idle);
    expect(fs.readFileSync(targetPath, 'utf8')).toBe(targetBytes);
    expect(store.get(readyFileStoreKey(AppUpdateSource.Auto))).toBeUndefined();
  });

  test('revalidates a ready installer source immediately before elevation', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    const filePath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);
    const internal = coordinator as unknown as {
      state: {
        info: AppUpdateInfo | null;
      };
    };
    if (!internal.state.info) {
      throw new Error('test fixture did not restore ready state');
    }
    internal.state.info.url = 'http://downloads.example/LobsterAI.exe';

    const result = await coordinator.installReadyUpdate();

    expect(result.success).toBe(false);
    expect(result.error).toBe(APP_UPDATE_URL_UNTRUSTED_ERROR);
    expect(result.state.status).toBe(AppUpdateStatus.Error);
    expect(result.state.info).toBeNull();
    expect(result.state.readyFilePath).toBeNull();
    expect(fs.existsSync(filePath)).toBe(false);
    expect(mocks.installUpdate).not.toHaveBeenCalled();
  });

  test('revalidates ready installer bytes immediately before elevation', async () => {
    const store = createStoreStub();
    const filePath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);
    fs.writeFileSync(filePath, 'tampered-installer-bytes');

    const result = await coordinator.installReadyUpdate();

    expect(result.success).toBe(false);
    expect(result.state.status).toBe(AppUpdateStatus.Available);
    expect(result.state.readyFilePath).toBeNull();
    expect(fs.existsSync(filePath)).toBe(false);
    expect(mocks.installUpdate).not.toHaveBeenCalled();
  });

  test('keeps policy receipt bound across auto-to-manual ready-file reuse', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          value: {
            version: READY_VERSION,
            windowsX64: {
              url: `https://updates.example.com/nextwork-${READY_VERSION}.exe`,
            },
          },
        },
      }),
    });
    const coordinator = new AppUpdateCoordinator(store);

    const firstManualCheck = await coordinator.checkNow({ manual: true });
    const secondManualCheck = await coordinator.checkNow({ manual: true });
    const install = await coordinator.installReadyUpdate();

    expect(firstManualCheck.state.status).toBe(AppUpdateStatus.Ready);
    expect(firstManualCheck.state.source).toBe(AppUpdateSource.Manual);
    expect(secondManualCheck.state.status).toBe(AppUpdateStatus.Ready);
    expect(install.success).toBe(true);
    expect(mocks.downloadUpdate).not.toHaveBeenCalled();
    expect(mocks.installUpdate).toHaveBeenCalledOnce();
  });

  test('returns to Ready and keeps the verified installer when install fails', async () => {
    const store = createStoreStub();
    const filePath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);
    expect(coordinator.getState().status).toBe(AppUpdateStatus.Ready);

    mocks.installUpdate.mockRejectedValue(new Error('The operation was canceled by the user.'));

    const result = await coordinator.installReadyUpdate();

    expect(result.success).toBe(false);
    expect(result.state.status).toBe(AppUpdateStatus.Ready);
    expect(result.state.readyFilePath).toBe(filePath);
    expect(result.state.errorMessage).toBe('The operation was canceled by the user.');
    expect(fs.existsSync(filePath)).toBe(true);
  });

  test('falls back to Available when the installer is gone after a failed install', async () => {
    const store = createStoreStub();
    const filePath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);

    mocks.installUpdate.mockImplementation(async () => {
      fs.unlinkSync(filePath);
      throw new Error(APP_UPDATE_INSTALL_NOT_FOUND_ERROR);
    });

    const result = await coordinator.installReadyUpdate();

    expect(result.success).toBe(false);
    expect(result.state.status).toBe(AppUpdateStatus.Available);
    expect(result.state.readyFilePath).toBeNull();
    expect(result.state.errorMessage).toBe(APP_UPDATE_INSTALL_NOT_FOUND_ERROR);
    expect(store.get(readyFileStoreKey(AppUpdateSource.Auto))).toBeUndefined();
  });

  test('check failure keeps a verified ready update installable', async () => {
    const store = createStoreStub();
    const filePath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);
    expect(coordinator.getState().status).toBe(AppUpdateStatus.Ready);

    mocks.fetch.mockRejectedValue(new Error('net::ERR_NETWORK_IO_SUSPENDED'));

    const check = await coordinator.checkNow();

    expect(check.success).toBe(false);
    expect(check.error).toBe('net::ERR_NETWORK_IO_SUSPENDED');
    expect(check.state.status).toBe(AppUpdateStatus.Ready);
    expect(check.state.readyFilePath).toBe(filePath);
    expect(check.state.errorMessage).toBeNull();

    mocks.installUpdate.mockResolvedValue(undefined);
    const install = await coordinator.installReadyUpdate();
    expect(install.success).toBe(true);
    expect(mocks.installUpdate).toHaveBeenCalledOnce();
  });

  test('check failure without a verified installer still degrades to Error', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    mocks.fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          value: {
            version: READY_VERSION,
            windowsX64: {
              url: `https://updates.example.com/LobsterAI-${READY_VERSION}.exe`,
            },
          },
        },
      }),
    });
    const coordinator = new AppUpdateCoordinator(store);

    const first = await coordinator.checkNow({ manual: true });
    expect(first.state.status).toBe(AppUpdateStatus.Available);

    mocks.fetch.mockRejectedValueOnce(new Error('net::ERR_NETWORK_IO_SUSPENDED'));
    const second = await coordinator.checkNow({ manual: true });

    expect(second.success).toBe(false);
    expect(second.state.status).toBe(AppUpdateStatus.Error);
    expect(second.state.errorMessage).toBe('net::ERR_NETWORK_IO_SUSPENDED');
  });

  test('installReadyUpdate accepts an Error state that still has a verified installer', async () => {
    const store = createStoreStub();
    seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);
    const internal = coordinator as unknown as {
      state: { status: AppUpdateStatus; errorMessage: string | null };
    };
    // Simulate a stray Error state (e.g. persisted by an older build) that
    // kept the verified installer around.
    internal.state.status = AppUpdateStatus.Error;
    internal.state.errorMessage = 'net::ERR_NETWORK_IO_SUSPENDED';

    mocks.installUpdate.mockResolvedValue(undefined);
    const result = await coordinator.installReadyUpdate();

    expect(result.success).toBe(true);
    expect(mocks.installUpdate).toHaveBeenCalledOnce();
  });

  test('installReadyUpdate still rejects when no verified installer exists', async () => {
    const coordinator = new AppUpdateCoordinator(createStoreStub());

    const result = await coordinator.installReadyUpdate();

    expect(result.success).toBe(false);
    expect(result.error).toBe(APP_UPDATE_INSTALL_NOT_READY_ERROR);
    expect(mocks.installUpdate).not.toHaveBeenCalled();
  });

  test('manual check reuses an installer downloaded by the auto flow', async () => {
    const store = createStoreStub();
    const extension = process.platform === 'darwin' ? '.dmg' : '.exe';
    const filePath = seedReadyFileWithUrl(
      store,
      updatesDir,
      AppUpdateSource.Auto,
      `https://updates.example.com/lobsterai-${READY_VERSION}${extension}`,
    );
    const coordinator = new AppUpdateCoordinator(store);

    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          value: {
            version: READY_VERSION,
            date: '2026-06-10',
            changeLog: {
              ch: { title: '', content: [] },
              en: { title: '', content: [] },
            },
            macIntel: { url: `https://updates.example.com/lobsterai-${READY_VERSION}.dmg` },
            macArm: { url: `https://updates.example.com/lobsterai-${READY_VERSION}.dmg` },
            windowsX64: { url: `https://updates.example.com/lobsterai-${READY_VERSION}.exe` },
          },
        },
      }),
    });

    const result = await coordinator.checkNow({ manual: true });

    expect(result.success).toBe(true);
    expect(result.updateFound).toBe(true);
    expect(result.state.status).toBe(AppUpdateStatus.Ready);
    expect(result.state.source).toBe(AppUpdateSource.Manual);
    expect(result.state.readyFilePath).toBe(filePath);
    expect(mocks.downloadUpdate).not.toHaveBeenCalled();
  });

  test('manual check does not reuse a same-version installer from a different URL', async () => {
    const store = createStoreStub();
    const oldFilePath = seedReadyFileWithUrl(
      store,
      updatesDir,
      AppUpdateSource.Auto,
      `https://updates.example.com/old-${READY_VERSION}.exe`,
    );
    const coordinator = new AppUpdateCoordinator(store);

    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          value: {
            version: READY_VERSION,
            date: '2026-06-10',
            changeLog: {
              ch: { title: '', content: [] },
              en: { title: '', content: [] },
            },
            windowsX64: { url: `https://updates.example.com/lobsterai-${READY_VERSION}.exe` },
          },
        },
      }),
    });

    const result = await coordinator.checkNow({ manual: true });

    expect(result.success).toBe(true);
    expect(result.updateFound).toBe(true);
    expect(result.state.status).toBe(AppUpdateStatus.Available);
    expect(result.state.readyFilePath).toBeNull();
    expect(fs.existsSync(oldFilePath)).toBe(false);
    expect(store.get(readyFileStoreKey(AppUpdateSource.Auto))).toBeUndefined();
    expect(mocks.downloadUpdate).not.toHaveBeenCalled();
  });

  test('clears a stale ready update when the server reports no newer version', async () => {
    const store = createStoreStub();
    const filePath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);

    // Server authoritatively says the app is up to date (latest == current).
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          value: {
            version: '1.0.0',
          },
        },
      }),
    });

    const result = await coordinator.checkNow({ manual: true });

    expect(result.success).toBe(true);
    expect(result.updateFound).toBe(false);
    expect(result.state.status).toBe(AppUpdateStatus.Idle);
    expect(result.state.info).toBeNull();
    expect(store.get(readyFileStoreKey(AppUpdateSource.Auto))).toBeUndefined();
    expect(store.get(readyFileStoreKey(AppUpdateSource.Manual))).toBeUndefined();
    await vi.waitFor(() => {
      expect(fs.existsSync(filePath)).toBe(false);
    });
  });

  test('restores installIncomplete after an install attempt that never completed', async () => {
    const store = createStoreStub();
    seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);
    mocks.installUpdate.mockResolvedValue(undefined);

    const result = await coordinator.installReadyUpdate();
    expect(result.success).toBe(true);

    const restored = new AppUpdateCoordinator(store);
    const state = restored.getState();
    expect(state.status).toBe(AppUpdateStatus.Ready);
    expect(state.installIncomplete).toBe(true);
  });

  test('does not restore a persisted ready file when the hash changed', () => {
    const store = createStoreStub();
    const filePath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    fs.writeFileSync(filePath, 'corrupted-installer-bytes');

    const coordinator = new AppUpdateCoordinator(store);
    const state = coordinator.getState();

    expect(state.status).toBe(AppUpdateStatus.Idle);
    expect(state.readyFilePath).toBeNull();
    expect(store.get(readyFileStoreKey(AppUpdateSource.Auto))).toBeUndefined();
  });

  // 2026-10-20 线上案例：测试机在 1.0.3 上下载了 1.0.4 的包，随后卸载、装回 1.0.1。
  // userData 不随卸载清理，于是这条「1.0.4 > 1.0.1」的记录活了下来，侧边栏摆出
  // 「更新已就绪 v1.0.4」和一颗绿色「重启完成更新」——而服务端按灰度给这个账号的
  // 是 1.0.3。判据：下载当时跑的是哪个版本。
  test('discards a ready file that a different install cycle downloaded', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    const filePath = seedReadyFileWithUrl(
      store,
      updatesDir,
      AppUpdateSource.Auto,
      `https://updates.example.com/nextwork-${READY_VERSION}.exe`,
      // 上一个安装周期（0.9.0）下载的包。
      '0.9.0',
    );

    const coordinator = new AppUpdateCoordinator(store);

    expect(coordinator.getState().status).toBe(AppUpdateStatus.Idle);
    expect(coordinator.getState().info).toBeNull();
    expect(store.get(readyFileStoreKey(AppUpdateSource.Auto))).toBeUndefined();
    // 安装包也一并删掉，不给它任何被捡回来的机会。
    await vi.waitFor(() => expect(fs.existsSync(filePath)).toBe(false));
  });

  test('restores a ready file downloaded by the version that is now running', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    const filePath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);

    const state = new AppUpdateCoordinator(store).getState();

    expect(state.status).toBe(AppUpdateStatus.Ready);
    expect(state.info?.latestVersion).toBe(READY_VERSION);
    expect(state.readyFilePath).toBe(filePath);
  });

  test('records the running version alongside a freshly downloaded installer', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    const filePath = path.join(updatesDir, `nextwork-update-${AppUpdateSource.Auto}-1.exe`);

    // 下载发生在 checkNow 内部：它先 prune 掉缓存目录里的旧安装包，所以文件必须由
    // 这个 mock 在「下载完成」的那一刻创建，不能提前摆好。
    mocks.downloadUpdate.mockImplementation(async () => {
      fs.mkdirSync(updatesDir, { recursive: true });
      fs.writeFileSync(filePath, 'installer-bytes');
      return {
        filePath,
        windowsInstallerUrlPolicyReceipt: {
          policyVersion: WINDOWS_INSTALLER_URL_POLICY_VERSION,
          inputOrigin: 'https://updates.example.com',
          finalOrigin: 'https://updates.example.com',
        },
      };
    });
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          value: {
            version: READY_VERSION,
            date: '2026-06-10',
            changeLog: {
              ch: { title: '', content: [] },
              en: { title: '', content: [] },
            },
            windowsX64: { url: `https://updates.example.com/nextwork-${READY_VERSION}.exe` },
          },
        },
      }),
    });

    const coordinator = new AppUpdateCoordinator(store);
    const result = await coordinator.checkNow();

    expect(result.state.status).toBe(AppUpdateStatus.Ready);
    const stored = store.get(readyFileStoreKey(AppUpdateSource.Auto)) as {
      downloadedFromVersion?: string;
    };
    expect(stored.downloadedFromVersion).toBe(CURRENT_APP_VERSION);
  });

  test('gives one retry when an attempted install left the version unchanged', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    const filePath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const stored = store.get<Record<string, unknown>>(readyFileStoreKey(AppUpdateSource.Auto));
    if (!stored) {
      throw new Error('test fixture was not persisted');
    }
    // 上一次确实拉起过安装器、应用也重启了，但版本一步没动。
    store.set(readyFileStoreKey(AppUpdateSource.Auto), {
      ...stored,
      installAttempted: true,
      installAttemptCount: 1,
    });

    const coordinator = new AppUpdateCoordinator(store);

    // 还没到上限：退回 Ready 让它再试一次，记录和安装包都必须留着。
    expect(coordinator.getState().status).toBe(AppUpdateStatus.Ready);
    expect(store.get(readyFileStoreKey(AppUpdateSource.Auto))).toBeDefined();
    expect(fs.existsSync(filePath)).toBe(true);
  });

  test('declares a cached update ineffective once install attempts hit the limit', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    const filePath = seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const stored = store.get<Record<string, unknown>>(readyFileStoreKey(AppUpdateSource.Auto));
    if (!stored) {
      throw new Error('test fixture was not persisted');
    }
    // 装过 APP_UPDATE_INSTALL_ATTEMPT_LIMIT 次，本产品版本号一步没动
    //（2026-10-20 线上：生产包被本地 testMode 残留拽去下载并拉起别的产品的安装器）。
    store.set(readyFileStoreKey(AppUpdateSource.Auto), {
      ...stored,
      installAttempted: true,
      installAttemptCount: APP_UPDATE_INSTALL_ATTEMPT_LIMIT,
    });

    const coordinator = new AppUpdateCoordinator(store);

    // 装不进去的包必须清掉并报错。否则每次启动都退回 Ready、UI 一直摆
    //「上次更新未完成，请重新安装」，用户点一辈子也升不上去。
    expect(coordinator.getState().status).toBe(AppUpdateStatus.Error);
    expect(coordinator.getState().errorMessage).toBe(APP_UPDATE_INSTALL_NO_EFFECT_ERROR);
    expect(store.get(readyFileStoreKey(AppUpdateSource.Auto))).toBeUndefined();
    await vi.waitFor(() => {
      expect(fs.existsSync(filePath)).toBe(false);
    });
  });

  test('refunds the attempt counter when the installer never launched', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);
    // UAC 被拒、被安全软件拦：应用压根没退出，这次不该算「装过」。
    mocks.installUpdate.mockRejectedValue(new Error('UAC denied'));

    const result = await coordinator.installReadyUpdate();

    expect(result.success).toBe(false);
    // 否则白白吃掉一次重试预算，两次 UAC 被拒就会把一个好包判死。
    const stored = store.get<Record<string, unknown>>(
      readyFileStoreKey(AppUpdateSource.Auto),
    );
    expect(stored?.installAttempted).toBe(false);
    expect(stored?.installAttemptCount).toBe(0);
  });

  test('folds a Node fs error from the installer into the install file marker', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);
    // 与真实 fs 错误同形：message 是英文系统文案，code 是稳定的 errno。
    const fsError = Object.assign(
      new Error("EACCES: permission denied, open 'C:\\Program Files\\NextWork\\NextWork.exe'"),
      { code: 'EACCES' },
    );
    mocks.installUpdate.mockRejectedValue(fsError);

    const result = await coordinator.installReadyUpdate();

    expect(result.success).toBe(false);
    // 跨 IPC 只带稳定 marker + code，英文原始报错不进界面。
    expect(result.state.errorMessage).toBe(`${APP_UPDATE_INSTALL_FILE_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}EACCES`);
  });

  test('keeps a non-fs installer error message verbatim for the renderer to translate', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = createStoreStub();
    seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);
    // 无 code 的错误（系统文案、带 marker 的内部错误）主进程不抢折，
    // 渲染层有它们的精确文案表。
    mocks.installUpdate.mockRejectedValue(new Error('The operation was canceled by the user.'));

    const result = await coordinator.installReadyUpdate();

    expect(result.state.errorMessage).toBe('The operation was canceled by the user.');
  });

  test('prefers NEXTWORK_UPDATE_CURRENT_VERSION for update test version overrides', async () => {
    process.env.NEXTWORK_UPDATE_CURRENT_VERSION = '0.9.0';
    const store = createStoreStub();
    const coordinator = new AppUpdateCoordinator(store);

    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          value: {
            version: '1.0.0',
            date: '2026-06-10',
            changeLog: {
              ch: { title: '', content: [] },
              en: { title: '', content: [] },
            },
            windowsX64: { url: 'https://updates.example.com/nextwork-1.0.0.exe' },
          },
        },
      }),
    });

    const result = await coordinator.checkNow({ manual: true });

    expect(result.updateFound).toBe(true);
    expect(mocks.fetch.mock.calls[0]?.[0]).toContain('version=0.9.0');
  });

  test('passes access token to the update check API for rollout targeting', async () => {
    const store = createStoreStub();
    store.set('auth_tokens', {
      accessToken: ' update-access-token ',
      refreshToken: 'refresh-token',
    });
    const coordinator = new AppUpdateCoordinator(store);

    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          value: {
            version: '1.0.0',
          },
        },
      }),
    });

    await coordinator.checkNow({ manual: true });

    expect(mocks.fetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({
          Accept: 'application/json',
          Authorization: 'Bearer update-access-token',
        }),
      }),
    );
  });

  test('reports a completed update once when relaunched as the attempted version', async () => {
    const store = createStoreStub();
    seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);
    mocks.installUpdate.mockResolvedValue(undefined);
    await coordinator.installReadyUpdate();

    // The installer finished and relaunched the app as the new version.
    mocks.getVersion.mockReturnValue(READY_VERSION);
    const relaunched = new AppUpdateCoordinator(store);

    expect(relaunched.getState().status).toBe(AppUpdateStatus.Idle);
    expect(relaunched.consumeCompletedUpdateVersion()).toBe(READY_VERSION);
    expect(relaunched.consumeCompletedUpdateVersion()).toBeNull();
    expect(store.get(readyFileStoreKey(AppUpdateSource.Auto))).toBeUndefined();
  });

  test('does not report a completed update without a prior install attempt', () => {
    const store = createStoreStub();
    seedReadyFile(store, updatesDir, AppUpdateSource.Auto);

    // App is already on the ready version, but no install was ever launched
    // (e.g. the user updated manually with the wizard from a browser download).
    mocks.getVersion.mockReturnValue(READY_VERSION);
    const coordinator = new AppUpdateCoordinator(store);

    expect(coordinator.consumeCompletedUpdateVersion()).toBeNull();
  });

  test('forwards the enterprise Defender-exclusion opt-out to the installer', async () => {
    const store = createStoreStub();
    store.set('enterprise_config', { disableDefenderExclusion: true });
    seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);
    mocks.installUpdate.mockResolvedValue(undefined);

    await coordinator.installReadyUpdate();

    expect(mocks.installUpdate).toHaveBeenCalledWith(
      expect.any(String),
      { expectedVersion: READY_VERSION, noDefenderExclusion: true },
    );
  });

  test('does not request the Defender opt-out without enterprise config', async () => {
    const store = createStoreStub();
    seedReadyFile(store, updatesDir, AppUpdateSource.Auto);
    const coordinator = new AppUpdateCoordinator(store);
    mocks.installUpdate.mockResolvedValue(undefined);

    await coordinator.installReadyUpdate();

    expect(mocks.installUpdate).toHaveBeenCalledWith(
      expect.any(String),
      { expectedVersion: READY_VERSION, noDefenderExclusion: false },
    );
  });
});
