import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { AppUpdateSource } from '../../shared/appUpdate/constants';

const mocks = vi.hoisted(() => ({
  appProfile: 'prod' as 'prod' | 'test',
  trashItem: vi.fn(),
  openPath: vi.fn(),
  showItemInFolder: vi.fn(),
  quit: vi.fn(),
  relaunch: vi.fn(),
  getPath: vi.fn(),
  fetch: vi.fn(),
}));

const cpMocks = vi.hoisted(() => ({
  exec: vi.fn(),
  execFile: vi.fn(),
  spawn: vi.fn(),
}));

const pathMocks = vi.hoisted(() => ({ usePosix: false }));

vi.mock('path', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof path }>();
  return {
    ...actual,
    // Stubbing process.platform does not change Node's native path implementation.
    // Keep the override local to these imports so Vitest's own paths are unaffected.
    default: new Proxy(actual.default, {
      get(target, key) {
        return Reflect.get(pathMocks.usePosix ? target.posix : target, key);
      },
    }),
  };
});

vi.mock('electron', () => ({
  app: {
    getPath: mocks.getPath,
    quit: mocks.quit,
    relaunch: mocks.relaunch,
  },
  session: {
    defaultSession: {
      fetch: mocks.fetch,
    },
  },
  shell: {
    trashItem: mocks.trashItem,
    openPath: mocks.openPath,
    showItemInFolder: mocks.showItemInFolder,
  },
}));

vi.mock('../appConstants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../appConstants')>();
  return {
    ...actual,
    get APP_PROFILE() { return mocks.appProfile; },
    get APP_USER_MODEL_ID() {
      return mocks.appProfile === 'test' ? 'com.nextwork.test' : 'com.nextwork.app';
    },
  };
});

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    exec: cpMocks.exec,
    execFile: cpMocks.execFile,
    spawn: cpMocks.spawn,
  };
});

import {
  APP_UPDATE_ELEVATION_DECLINED_ERROR,
  APP_UPDATE_INSTALL_LAUNCH_FAILED_ERROR,
  APP_UPDATE_INSTALL_MOUNT_FAILED_ERROR,
  APP_UPDATE_INSTALL_NOT_FOUND_ERROR,
} from '../../shared/appUpdate/constants';
import {
  buildMacSwapInstallCommand,
  buildMacSwapPaths,
  buildWindowsInstallerLaunchScript,
  buildWindowsPowerShellCandidatePaths,
  downloadUpdate,
  findAttachedDevEntries,
  installUpdate,
  MAC_SWAP_BACKUP_INFIX,
  MAC_SWAP_ROLLED_BACK_EXIT_CODE,
  MAC_SWAP_STAGING_INFIX,
  parseHdiutilAttachOutput,
  parseMachOArchitectures,
  resolveWindowsPowerShellPath,
  swapInstallMacApp,
  WINDOWS_NO_DEFENDER_EXCLUSION_ARG,
  WINDOWS_UAC_DECLINED_EXIT_CODE,
  WindowsInstallerLauncherFallback,
} from './appUpdateInstaller';
import { WINDOWS_INSTALLER_URL_POLICY_VERSION } from './appUpdateUrlPolicy';

const INSTALLER_PATH = 'C:\\Users\\test\\AppData\\Roaming\\LobsterAI\\updates\\lobsterai-update-manual-1.exe';

describe('Windows update install', () => {
  const originalPlatform = process.platform;

  const mockSilentLaunchResult = (error: Error | null, stderr = '') => {
    cpMocks.execFile.mockImplementation(
      (
        _file: string,
        _args: string[],
        _opts: unknown,
        callback: (error: Error | null, stdout: string, stderr: string) => void,
      ) => {
        setImmediate(() => callback(error, '', stderr));
        return {} as never;
      },
    );
  };

  beforeEach(() => {
    mocks.openPath.mockReset();
    mocks.showItemInFolder.mockReset();
    mocks.quit.mockReset();
    mocks.relaunch.mockReset();
    cpMocks.spawn.mockReset();
    cpMocks.execFile.mockReset();
    Object.defineProperty(process, 'platform', { value: 'win32' });
    vi.spyOn(fs.promises, 'stat').mockResolvedValue({ size: 1024 } as fs.Stats);
    vi.spyOn(fs, 'lstatSync').mockReturnValue({
      isFile: () => true,
      isSymbolicLink: () => false,
    } as fs.Stats);
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    vi.restoreAllMocks();
  });

  test('launches the update-mode installer through PowerShell and quits on success', async () => {
    mockSilentLaunchResult(null);

    await installUpdate(INSTALLER_PATH);

    expect(cpMocks.execFile).toHaveBeenCalledOnce();
    const [file, args] = cpMocks.execFile.mock.calls[0] as [string, string[]];
    expect(file).toMatch(
      /^[A-Z]:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i,
    );
    expect(file.toLowerCase()).not.toBe('powershell.exe');
    expect(args).toContain('-NoProfile');
    expect(args).toContain('-NonInteractive');
    const script = args[args.length - 1];
    expect(script).toContain('-FilePath $installer');
    expect(script).toContain('$env:NEXTWORK_UPDATE_INSTALLER_PATH');
    expect(script).not.toContain(INSTALLER_PATH);
    expect(script).toContain(`'--force-run','--updated'`);
    expect(script).not.toContain(`'/S'`);
    const options = cpMocks.execFile.mock.calls[0]?.[2] as {
      env?: NodeJS.ProcessEnv;
    };
    expect(options.env?.NEXTWORK_UPDATE_INSTALLER_PATH).toBe(INSTALLER_PATH);
    expect(mocks.quit).toHaveBeenCalledOnce();
    // The wizard path must not run: silent launch succeeded.
    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(mocks.showItemInFolder).not.toHaveBeenCalled();
  });

  test('maps a declined UAC prompt to the stable marker and stays running', async () => {
    mockSilentLaunchResult(
      Object.assign(new Error('powershell exited with 1223'), {
        code: WINDOWS_UAC_DECLINED_EXIT_CODE,
      }),
      'Der Vorgang wurde durch den Benutzer abgebrochen.',
    );

    await expect(installUpdate(INSTALLER_PATH)).rejects.toThrow(
      APP_UPDATE_ELEVATION_DECLINED_ERROR,
    );

    // No interactive fallback: it would raise a second elevation prompt.
    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(mocks.showItemInFolder).not.toHaveBeenCalled();
    expect(mocks.quit).not.toHaveBeenCalled();
  });

  test('falls back to the interactive installer when PowerShell is unavailable', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(fs.lstatSync).mockImplementation(() => {
      throw Object.assign(new Error('not found'), { code: 'ENOENT' });
    });
    mocks.openPath.mockResolvedValue('');

    await installUpdate(INSTALLER_PATH);

    expect(cpMocks.execFile).not.toHaveBeenCalled();
    expect(mocks.openPath).toHaveBeenCalledWith(INSTALLER_PATH);
    expect(mocks.quit).toHaveBeenCalledOnce();
    expect(mocks.showItemInFolder).not.toHaveBeenCalled();
    expect(warnSpy.mock.calls.flat().join(' ')).toContain(
      `launcher_fallback=${WindowsInstallerLauncherFallback.WizardNoArgs}`,
    );
  });

  test('falls back to the interactive installer when trusted PowerShell is blocked', async () => {
    mockSilentLaunchResult(
      Object.assign(new Error('spawn blocked'), { code: 'EACCES' }),
    );
    mocks.openPath.mockResolvedValue('');

    await installUpdate(INSTALLER_PATH);

    expect(cpMocks.execFile).toHaveBeenCalledOnce();
    expect(mocks.openPath).toHaveBeenCalledWith(INSTALLER_PATH);
    expect(mocks.quit).toHaveBeenCalledOnce();
  });

  test('reveals the installer in Explorer when the fallback launch also fails', async () => {
    mockSilentLaunchResult(Object.assign(new Error('blocked'), { code: 1 }));
    mocks.openPath.mockResolvedValue('Access is denied.');

    await expect(installUpdate(INSTALLER_PATH)).rejects.toThrow(
      `${APP_UPDATE_INSTALL_LAUNCH_FAILED_ERROR}: Access is denied.`,
    );

    expect(mocks.showItemInFolder).toHaveBeenCalledWith(INSTALLER_PATH);
    expect(mocks.quit).not.toHaveBeenCalled();
  });

  test('rejects when the installer file is missing', async () => {
    const enoent = Object.assign(new Error('not found'), { code: 'ENOENT' });
    vi.spyOn(fs.promises, 'stat').mockRejectedValue(enoent);

    await expect(installUpdate(INSTALLER_PATH)).rejects.toThrow(APP_UPDATE_INSTALL_NOT_FOUND_ERROR);

    expect(cpMocks.execFile).not.toHaveBeenCalled();
    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(mocks.quit).not.toHaveBeenCalled();
  });

  test('forwards the enterprise no-exclusion switch to the installer', async () => {
    mockSilentLaunchResult(null);

    await installUpdate(INSTALLER_PATH, { noDefenderExclusion: true });

    const [, args] = cpMocks.execFile.mock.calls[0] as [string, string[]];
    const script = args[args.length - 1];
    expect(script).toContain(`'--force-run','--updated','${WINDOWS_NO_DEFENDER_EXCLUSION_ARG}'`);
  });

  test('omits the no-exclusion switch by default', async () => {
    mockSilentLaunchResult(null);

    await installUpdate(INSTALLER_PATH);

    const [, args] = cpMocks.execFile.mock.calls[0] as [string, string[]];
    const script = args[args.length - 1];
    expect(script).not.toContain(WINDOWS_NO_DEFENDER_EXCLUSION_ARG);
  });

  test('passes a metacharacter-containing installer path only through the child environment', async () => {
    const installerPath = "C:\\Users\\o'brien & team\\updates\\setup.exe";
    mockSilentLaunchResult(null);

    await installUpdate(installerPath);

    const [, args, options] = cpMocks.execFile.mock.calls[0] as [
      string,
      string[],
      { env?: NodeJS.ProcessEnv },
    ];
    expect(args.at(-1)).not.toContain(installerPath);
    expect(options.env?.NEXTWORK_UPDATE_INSTALLER_PATH).toBe(installerPath);
  });
});

describe('Windows PowerShell path resolution', () => {
  test('prefers Sysnative for a 32-bit process on 64-bit Windows', () => {
    expect(buildWindowsPowerShellCandidatePaths({
      systemRoot: 'D:\\Windows',
      processArch: 'ia32',
      env: { PROCESSOR_ARCHITEW6432: 'AMD64' },
    })).toEqual([
      'D:\\Windows\\Sysnative\\WindowsPowerShell\\v1.0\\powershell.exe',
      'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ]);
  });

  test('uses System32 directly for a native 64-bit process', () => {
    expect(buildWindowsPowerShellCandidatePaths({
      systemRoot: 'C:\\Windows',
      processArch: 'x64',
      env: {},
    })).toEqual([
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ]);
  });

  test('selects only a trusted existing candidate and never searches PATH', () => {
    const inspected: string[] = [];
    const result = resolveWindowsPowerShellPath({
      systemRoot: 'C:\\Windows',
      processArch: 'ia32',
      env: {
        PROCESSOR_ARCHITEW6432: 'AMD64',
        PATH: 'C:\\Users\\attacker\\bin',
      },
      isTrustedFile: candidate => {
        inspected.push(candidate);
        return candidate.includes('\\System32\\');
      },
    });

    expect(result).toBe(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
    expect(inspected).not.toContain('C:\\Users\\attacker\\bin\\powershell.exe');
  });

  test('rejects a relative SystemRoot instead of resolving it through cwd', () => {
    expect(resolveWindowsPowerShellPath({
      systemRoot: '..\\Windows',
      processArch: 'x64',
      env: {},
      isTrustedFile: () => true,
    })).toBeNull();
  });

  test('rejects a user-writable fake SystemRoot even when it contains a file', () => {
    expect(resolveWindowsPowerShellPath({
      systemRoot: 'C:\\Users\\attacker\\fake-windows',
      processArch: 'x64',
      env: {},
      isTrustedFile: () => true,
    })).toBeNull();
  });
});

describe('buildWindowsInstallerLaunchScript', () => {
  test('reads the installer path from an environment variable instead of script text', () => {
    const script = buildWindowsInstallerLaunchScript();

    expect(script).toContain('$env:NEXTWORK_UPDATE_INSTALLER_PATH');
    expect(script).toContain('-FilePath $installer');
  });

  test('converts a declined elevation into the dedicated exit code', () => {
    const script = buildWindowsInstallerLaunchScript();

    expect(script).toContain(`$native -eq ${WINDOWS_UAC_DECLINED_EXIT_CODE}`);
    expect(script).toContain(`exit ${WINDOWS_UAC_DECLINED_EXIT_CODE}`);
    expect(script).toContain("$ErrorActionPreference = 'Stop'");
  });
});

describe('Windows update download URL enforcement', () => {
  const originalPlatform = process.platform;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-download-policy-'));
    mocks.getPath.mockReset();
    mocks.getPath.mockReturnValue(tmpDir);
    mocks.fetch.mockReset();
    Object.defineProperty(process, 'platform', { value: 'win32' });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  test('rejects an insecure input before fetching or creating a partial file', async () => {
    await expect(downloadUpdate(
      'http://downloads.example.com/LobsterAI.exe',
      'manual',
      () => {},
    )).rejects.toThrow('update-url-untrusted');

    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(tmpDir, 'updates'))).toBe(false);
  });

  test('downloads directly without relying on Electron response.url', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const bytes = new TextEncoder().encode('signed-installer-placeholder');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
    mocks.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      url: '',
      headers: new Headers({ 'content-length': String(bytes.byteLength) }),
      body,
    });

    const inputUrl =
      'https://downloads.example.com/LobsterAI.exe?inputToken=do-not-log';
    const result = await downloadUpdate(
      inputUrl,
      'auto',
      () => {},
    );

    expect(mocks.fetch).toHaveBeenCalledWith(
      inputUrl,
      expect.objectContaining({
        redirect: 'error',
        signal: expect.any(AbortSignal),
      }),
    );
    expect(fs.readFileSync(result.filePath)).toEqual(Buffer.from(bytes));
    expect(result.windowsInstallerUrlPolicyReceipt).toEqual({
      policyVersion: WINDOWS_INSTALLER_URL_POLICY_VERSION,
      inputOrigin: 'https://downloads.example.com',
      finalOrigin: 'https://downloads.example.com',
    });
    expect(logSpy.mock.calls.flat().join(' ')).not.toContain('do-not-log');
  });

  test('leaves no cached file when the Windows fetch rejects a redirect', async () => {
    mocks.fetch.mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(downloadUpdate(
      'https://downloads.example.com/LobsterAI.exe',
      'auto',
      () => {},
    )).rejects.toThrow('Failed to fetch');

    expect(mocks.fetch).toHaveBeenCalledWith(
      'https://downloads.example.com/LobsterAI.exe',
      expect.objectContaining({ redirect: 'error' }),
    );
    expect(fs.existsSync(path.join(tmpDir, 'updates'))).toBe(false);
  });
});

describe('hdiutil plist parsing', () => {
  test('extracts the mount point and dev entries from an APFS attach result', () => {
    // Real-world shape: entity order is not device order.
    const json = JSON.stringify({
      'system-entities': [
        { 'content-hint': 'GUID_partition_scheme', 'dev-entry': '/dev/disk4' },
        { 'dev-entry': '/dev/disk5s1', 'mount-point': '/Volumes/LobsterAI', 'volume-kind': 'apfs' },
        { 'content-hint': 'EF57347C-0000-11AA-AA11-00306543ECAC', 'dev-entry': '/dev/disk5' },
        { 'content-hint': 'Apple_APFS', 'dev-entry': '/dev/disk4s1' },
      ],
    });

    const result = parseHdiutilAttachOutput(json);

    expect(result.mountPoint).toBe('/Volumes/LobsterAI');
    expect(result.devEntries).toEqual(['/dev/disk4', '/dev/disk5s1', '/dev/disk5', '/dev/disk4s1']);
  });

  test('extracts the mount point from an HFS attach result', () => {
    const json = JSON.stringify({
      'system-entities': [
        { 'content-hint': 'GUID_partition_scheme', 'dev-entry': '/dev/disk4' },
        { 'content-hint': 'Apple_HFS', 'dev-entry': '/dev/disk4s1', 'mount-point': '/Volumes/LobsterAI 1' },
      ],
    });

    const result = parseHdiutilAttachOutput(json);

    expect(result.mountPoint).toBe('/Volumes/LobsterAI 1');
  });

  test('reports no mount point when the volume failed to mount', () => {
    const json = JSON.stringify({
      'system-entities': [
        { 'content-hint': 'GUID_partition_scheme', 'dev-entry': '/dev/disk4' },
        { 'content-hint': 'Apple_HFS', 'dev-entry': '/dev/disk4s1' },
      ],
    });

    const result = parseHdiutilAttachOutput(json);

    expect(result.mountPoint).toBeUndefined();
    expect(result.devEntries).toEqual(['/dev/disk4', '/dev/disk4s1']);
  });

  test('preserves special characters in mount points', () => {
    const mountPoint = '/Volumes/龙虾 Test & Vol';
    const json = JSON.stringify({
      'system-entities': [{ 'dev-entry': '/dev/disk4s1', 'mount-point': mountPoint }],
    });

    expect(parseHdiutilAttachOutput(json).mountPoint).toBe(mountPoint);
  });

  test('treats malformed output as no mount point', () => {
    expect(parseHdiutilAttachOutput('not json')).toEqual({ mountPoint: undefined, devEntries: [] });
    expect(parseHdiutilAttachOutput('')).toEqual({ mountPoint: undefined, devEntries: [] });
    expect(parseHdiutilAttachOutput('{}')).toEqual({ mountPoint: undefined, devEntries: [] });
  });

  test('finds dev entries of an attached image by image path', () => {
    const json = JSON.stringify({
      images: [
        {
          'image-path': '/tmp/other.dmg',
          'system-entities': [{ 'dev-entry': '/dev/disk9' }],
        },
        {
          'image-path': '/tmp/update.dmg',
          'system-entities': [{ 'dev-entry': '/dev/disk4' }, { 'dev-entry': '/dev/disk4s1' }],
        },
      ],
    });

    expect(findAttachedDevEntries(json, '/tmp/update.dmg')).toEqual(['/dev/disk4', '/dev/disk4s1']);
    expect(findAttachedDevEntries(json, '/tmp/missing.dmg')).toEqual([]);
    expect(findAttachedDevEntries('not json', '/tmp/update.dmg')).toEqual([]);
  });
});

describe('Mach-O architecture parsing', () => {
  const thin64 = (cpuType: number, littleEndian = true): Buffer => {
    const header = Buffer.alloc(32);
    // 小端二进制的头四个字节是 cf fa ed fe，其后的 cputype 同样是小端；
    // 大端则整段都是大端。两种情形都照文件真实字节写，字节序交给解析器判。
    header.writeUInt32BE(littleEndian ? 0xcffaedfe : 0xfeedfacf, 0);
    if (littleEndian) {
      header.writeUInt32LE(cpuType, 4);
    } else {
      header.writeUInt32BE(cpuType, 4);
    }
    return header;
  };

  const fat = (cpuTypes: number[], use64 = false): Buffer => {
    const entrySize = use64 ? 32 : 20;
    const header = Buffer.alloc(8 + cpuTypes.length * entrySize);
    header.writeUInt32BE(use64 ? 0xcafebabf : 0xcafebabe, 0);
    header.writeUInt32BE(cpuTypes.length, 4);
    cpuTypes.forEach((cpuType, index) => {
      header.writeUInt32BE(cpuType, 8 + index * entrySize);
    });
    return header;
  };

  test('reads thin little-endian binaries as macOS ships them', () => {
    expect(parseMachOArchitectures(thin64(0x0100000c))).toEqual(['arm64']);
    expect(parseMachOArchitectures(thin64(0x01000007))).toEqual(['x86_64']);
  });

  test('reads big-endian thin binaries', () => {
    expect(parseMachOArchitectures(thin64(0x0100000c, false))).toEqual(['arm64']);
  });

  test('reads universal binaries and dedupes repeated slices', () => {
    expect(parseMachOArchitectures(fat([0x0100000c, 0x01000007]))).toEqual(['arm64', 'x86_64']);
    expect(parseMachOArchitectures(fat([0x0100000c, 0x0100000c]))).toEqual(['arm64']);
    expect(parseMachOArchitectures(fat([0x0100000c, 0x01000007], true))).toEqual(['arm64', 'x86_64']);
  });

  test('reports unrecognized cputypes instead of failing the whole read', () => {
    expect(parseMachOArchitectures(thin64(0x00000099))).toEqual(['unknown-0x99']);
  });

  test('rejects truncated headers, bad magic and implausible slice counts', () => {
    expect(() => parseMachOArchitectures(Buffer.alloc(4))).toThrow(/truncated/);
    expect(() => parseMachOArchitectures(Buffer.from('#!/bin/sh', 'utf8'))).toThrow(/Unrecognized Mach-O magic/);
    const corrupted = fat([0x0100000c]);
    corrupted.writeUInt32BE(4096, 4);
    expect(() => parseMachOArchitectures(corrupted)).toThrow(/slice count/);
    const shortFat = Buffer.alloc(10);
    shortFat.writeUInt32BE(0xcafebabe, 0);
    shortFat.writeUInt32BE(2, 4);
    expect(() => parseMachOArchitectures(shortFat)).toThrow(/fat Mach-O header is truncated/);
  });

  // 构造的字节容易把字节序写反（这个测试自己就写反过两次），所以再拿仓库里
  // 现成的 darwin 预编译产物对一遍真货。产物不存在时跳过，不让缺依赖变红。
  test('matches the darwin binaries that ship in this repo', () => {
    const samples: Array<[string, string[]]> = [
      ['node_modules/better-sqlite3/prebuilds/darwin-arm64.node', ['arm64']],
      ['node_modules/better-sqlite3/prebuilds/darwin-x64.node', ['x86_64']],
      ['node_modules/@electron-internal/extract-zip/index.darwin-universal.node', ['x86_64', 'arm64']],
    ];
    let checked = 0;
    for (const [relativePath, expected] of samples) {
      if (!fs.existsSync(relativePath)) {
        continue;
      }
      checked += 1;
      const header = fs.readFileSync(relativePath).subarray(0, 4096);
      expect(parseMachOArchitectures(header), relativePath).toEqual(expected);
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('mac swap builders', () => {
  beforeEach(() => {
    pathMocks.usePosix = true;
  });

  afterEach(() => {
    pathMocks.usePosix = false;
  });

  test('places staging and backup next to the target app, hidden and not .app-suffixed', () => {
    const swapPaths = buildMacSwapPaths('/Applications/Lobster AI.app', 1234);

    expect(path.dirname(swapPaths.staging)).toBe('/Applications');
    expect(path.dirname(swapPaths.backup)).toBe('/Applications');
    expect(path.basename(swapPaths.staging)).toBe(`.Lobster AI.app${MAC_SWAP_STAGING_INFIX}1234`);
    expect(path.basename(swapPaths.backup)).toBe(`.Lobster AI.app${MAC_SWAP_BACKUP_INFIX}1234`);
    expect(swapPaths.staging.endsWith('.app')).toBe(false);
    expect(swapPaths.backup.endsWith('.app')).toBe(false);
  });

  test('builds a staged-copy, guarded-backup, rollback and cleanup sequence', () => {
    const target = '/Applications/LobsterAI.app';
    const swapPaths = buildMacSwapPaths(target, 7);

    const cmd = buildMacSwapInstallCommand('/Volumes/LobsterAI/LobsterAI.app', target, swapPaths);

    const cpIndex = cmd.indexOf(`cp -R '/Volumes/LobsterAI/LobsterAI.app' '${swapPaths.staging}'`);
    const backupIndex = cmd.indexOf(`mv '${target}' '${swapPaths.backup}'`);
    const swapIndex = cmd.indexOf(`mv '${swapPaths.staging}' '${target}'`);
    const rollbackIndex = cmd.indexOf(`mv '${swapPaths.backup}' '${target}'`);
    expect(cpIndex).toBe(0);
    expect(backupIndex).toBeGreaterThan(cpIndex);
    expect(swapIndex).toBeGreaterThan(backupIndex);
    expect(rollbackIndex).toBeGreaterThan(swapIndex);
    expect(cmd).toContain(`exit ${MAC_SWAP_ROLLED_BACK_EXIT_CODE}`);
    expect(cmd).toContain(`[ ! -e '${target}' ]`);
    expect(cmd).toContain(`rm -rf '${swapPaths.backup}'`);
  });

  test('single-quotes paths containing spaces and quotes', () => {
    const target = `/Applications/It's "Lobster".app`;
    const swapPaths = buildMacSwapPaths(target, 7);

    const cmd = buildMacSwapInstallCommand('/Volumes/src.app', target, swapPaths);

    expect(cmd).toContain(`'/Applications/It'\\''s "Lobster".app'`);
  });
});

describe('macOS DMG install', () => {
  const originalPlatform = process.platform;
  const originalArch = process.arch;
  const originalResourcesPath = (process as { resourcesPath?: string }).resourcesPath;
  const USER_DATA = '/Users/test/Library/Application Support/NextWork';
  const DMG_PATH = `${USER_DATA}/updates/nextwork-update-auto-1.dmg`;
  const TARGET_APP = '/Applications/NextWork.app';
  const SOURCE_APP = '/Volumes/NextWork/NextWork.app';

  const attachNoMountJson = JSON.stringify({
    'system-entities': [
      { 'content-hint': 'GUID_partition_scheme', 'dev-entry': '/dev/disk4' },
      { 'content-hint': 'Apple_HFS', 'dev-entry': '/dev/disk4s1' },
    ],
  });

  const attachMountedJson = (mountPoint: string) =>
    JSON.stringify({
      'system-entities': [
        { 'content-hint': 'GUID_partition_scheme', 'dev-entry': '/dev/disk4' },
        { 'content-hint': 'Apple_HFS', 'dev-entry': '/dev/disk4s1', 'mount-point': mountPoint },
      ],
    });

  /** Responds to consecutive `hdiutil attach` calls; other commands succeed with empty output. */
  let attachResponders: Array<(cmd: string) => string>;
  let attachCommands: string[];
  let detachCommands: string[];
  /** Every command passed to exec, in call order. */
  let execCommands: string[];
  /** Per-test hook to fail or answer specific commands; undefined falls through to defaults. */
  let execOverride: ((cmd: string) => { error?: Error; stdout?: string } | undefined) | null;
  /** readdir result for the target app's parent directory. */
  let applicationsEntries: string[];

  const respondNoMount = () => attachNoMountJson;
  const respondMountedAtVolumes = () => attachMountedJson('/Volumes/NextWork');
  const respondMountedAtRequestedPoint = (cmd: string) => {
    const match = cmd.match(/-mountpoint '([^']+)'/);
    return attachMountedJson(match ? match[1] : '/Volumes/unexpected');
  };

  /**
   * 架构校验现在直接读可执行文件的 Mach-O 头部（以前靠 `lipo -archs`，而
   * lipo 来自 Xcode CLT，没装的机器会让整次更新失败）。这里造一个小端 64 位
   * thin 文件头，架构跟着宿主 process.arch 走 —— 产品用宿主架构换算期望值
   * （x64 → x86_64），写死就会在 x64 机器上必然被判架构不符。
   */
  const fakeMachOFileHandle = (
    arch: 'x86_64' | 'arm64' = process.arch === 'x64' ? 'x86_64' : 'arm64',
  ): fs.promises.FileHandle => {
    const header = Buffer.alloc(4096);
    header.writeUInt32BE(0xcffaedfe, 0); // 小端 MH_MAGIC_64 的实际字节
    header.writeUInt32LE(arch === 'x86_64' ? 0x01000007 : 0x0100000c, 4);
    return {
      read: async (buffer: Buffer, offset: number, length: number) => {
        const bytesRead = Math.min(length, header.length);
        header.copy(buffer, offset, 0, bytesRead);
        return { bytesRead, buffer };
      },
      close: async () => {},
    } as unknown as fs.promises.FileHandle;
  };

  const isSwapInCommand = (cmd: string) =>
    cmd.startsWith('mv ') && cmd.includes(MAC_SWAP_STAGING_INFIX) && cmd.endsWith(`'${TARGET_APP}'`);
  const isRollbackCommand = (cmd: string) =>
    cmd.startsWith('mv ') && cmd.includes(MAC_SWAP_BACKUP_INFIX) && cmd.endsWith(`'${TARGET_APP}'`);

  const failPrivilegedInstall = (message: string) => {
    cpMocks.execFile.mockImplementation(
      (
        _file: string,
        _args: string[],
        _opts: unknown,
        callback: (error: Error | null, stdout: string, stderr: string) => void,
      ) => {
        setImmediate(() => callback(new Error(message), '', ''));
        return {} as never;
      },
    );
  };

  /** plutil stand-in that echoes stdin, so exec fixtures can be JSON directly. */
  const fakePlutilProcess = () => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter & { setEncoding: (encoding: string) => void };
      stderr: EventEmitter & { setEncoding: (encoding: string) => void };
      stdin: { on: (event: string, listener: () => void) => void; end: (data?: string) => void };
    };
    child.stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
    child.stderr = Object.assign(new EventEmitter(), { setEncoding: () => {} });
    child.stdin = {
      on: () => {},
      end: (data?: string) => {
        setImmediate(() => {
          child.stdout.emit('data', data ?? '');
          child.emit('close', 0);
        });
      },
    };
    return child;
  };

  beforeEach(() => {
    mocks.openPath.mockReset();
    mocks.showItemInFolder.mockReset();
    mocks.quit.mockReset();
    mocks.relaunch.mockReset();
    mocks.getPath.mockReset();
    mocks.getPath.mockImplementation((name: string) => {
      if (name === 'home') return '/Users/test';
      if (name === 'temp') return os.tmpdir();
      return USER_DATA;
    });
    cpMocks.exec.mockReset();
    cpMocks.execFile.mockReset();
    cpMocks.spawn.mockReset();

    Object.defineProperty(process, 'platform', { value: 'darwin' });
    pathMocks.usePosix = true;
    Object.defineProperty(process, 'resourcesPath', {
      value: `${TARGET_APP}/Contents/Resources`,
      configurable: true,
    });

    attachResponders = [];
    attachCommands = [];
    detachCommands = [];
    execCommands = [];
    execOverride = null;
    applicationsEntries = ['NextWork.app'];
    mocks.appProfile = 'prod';
    mocks.trashItem.mockReset().mockResolvedValue(undefined);

    cpMocks.exec.mockImplementation(
      (
        cmd: string,
        _opts: unknown,
        callback: (error: Error | null, stdout: string, stderr: string) => void,
      ) => {
        execCommands.push(cmd);
        const finish = (error: Error | null, stdout = '') =>
          setImmediate(() => callback(error, stdout, ''));
        const override = execOverride?.(cmd);
        if (override) {
          finish(override.error ?? null, override.stdout ?? '');
        } else if (cmd.startsWith('hdiutil attach')) {
          attachCommands.push(cmd);
          const responder = attachResponders.shift() ?? respondNoMount;
          finish(null, responder(cmd));
        } else if (cmd.startsWith('hdiutil detach')) {
          detachCommands.push(cmd);
          finish(null, '');
        } else if (cmd.startsWith('plutil -extract CFBundleIdentifier raw')) {
          finish(null, 'com.nextwork.app');
        } else if (cmd.startsWith('plutil -extract CFBundleExecutable raw')) {
          finish(null, 'NextWork');
        } else if (cmd.startsWith('plutil -extract CFBundleShortVersionString raw')) {
          finish(null, '2.0.0');
        } else {
          finish(null, '');
        }
        return {} as never;
      },
    );
    cpMocks.execFile.mockImplementation(
      (
        _file: string,
        _args: string[],
        _opts: unknown,
        callback: (error: Error | null, stdout: string, stderr: string) => void,
      ) => {
        setImmediate(() => callback(null, '', ''));
        return {} as never;
      },
    );
    cpMocks.spawn.mockImplementation((file: string) => {
      if (file === 'plutil') {
        return fakePlutilProcess() as never;
      }
      return { unref: vi.fn() } as never;
    });

    vi.spyOn(fs.promises, 'stat').mockResolvedValue({ size: 1024 } as fs.Stats);
    vi.spyOn(fs.promises, 'lstat').mockResolvedValue({} as fs.Stats);
    vi.spyOn(fs.promises, 'mkdir').mockResolvedValue(undefined);
    vi.spyOn(fs.promises, 'unlink').mockResolvedValue(undefined);
    vi.spyOn(fs.promises, 'rmdir').mockResolvedValue(undefined);
    vi.spyOn(fs.promises, 'rm').mockResolvedValue(undefined);
    // installMacDmg 收尾段用 access(X_OK) 验证新 bundle 可执行文件存在，
    // 不存在则退回 app.relaunch() 默认路径。mock 成可达让 relaunch 断言稳定。
    vi.spyOn(fs.promises, 'access').mockResolvedValue(undefined);
    vi.spyOn(fs.promises, 'readdir').mockImplementation(((dir: fs.PathLike) => {
      const dirPath = String(dir);
      if (dirPath.endsWith(path.join('Contents', 'MacOS'))) {
        return Promise.resolve(['NextWork']);
      }
      if (dirPath === path.dirname(TARGET_APP)) {
        return Promise.resolve(applicationsEntries);
      }
      return Promise.resolve(['NextWork.app']);
    }) as never);
    // 挂载点里的可执行文件在测试环境并不存在，架构校验的头部读取只能走桩。
    vi.spyOn(fs.promises, 'open').mockResolvedValue(fakeMachOFileHandle());
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    pathMocks.usePosix = false;
    Object.defineProperty(process, 'arch', { value: originalArch });
    mocks.appProfile = 'prod';
    Object.defineProperty(process, 'resourcesPath', {
      value: originalResourcesPath,
      configurable: true,
    });
    vi.restoreAllMocks();
  });

  test('mounts, validates and swap-installs in-process on the happy path', async () => {
    attachResponders = [respondMountedAtVolumes];

    await installUpdate(DMG_PATH);

    expect(attachCommands).toHaveLength(1);
    expect(attachCommands[0]).toContain('-plist');
    expect(attachCommands[0]).not.toContain('-mountpoint');

    // 2026-11-20 起 macOS 更新不再走 detached post-quit helper（孤儿进程在
    // 部分客户机上被外部 SIGKILL，2026-11-20 线上 6/6 失败）：换包在应用
    // 进程内完成——staging 拷贝 + 原子 mv（swapInstallMacApp），然后主进程
    // 自己收尾：detach、删 dmg、relaunch、quit。
    expect(cpMocks.spawn).not.toHaveBeenCalledWith(
      '/bin/sh',
      [expect.stringContaining('nextwork-mac-update-')],
      expect.anything(),
    );
    const swapIndex = execCommands.findIndex((cmd) => cmd.startsWith('cp -R'));
    const swapInIndex = execCommands.findIndex((cmd) => isSwapInCommand(cmd));
    expect(swapIndex).toBeGreaterThanOrEqual(0);
    expect(swapInIndex).toBeGreaterThan(swapIndex);
    // In-process 收尾：卸挂载 + 删 DMG。
    expect(detachCommands.length).toBeGreaterThan(0);
    expect(fs.promises.unlink).toHaveBeenCalledWith(DMG_PATH);
    // relaunch 指向新 bundle 的可执行文件，然后退出。
    expect(mocks.relaunch).toHaveBeenCalledWith(
      expect.objectContaining({
        execPath: `${TARGET_APP}/Contents/MacOS/NextWork`,
      }),
    );
    expect(mocks.quit).toHaveBeenCalledOnce();
    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(mocks.trashItem).not.toHaveBeenCalled();
    expect(fs.promises.mkdir).not.toHaveBeenCalled();
  });

  describe('cross-brand updates', () => {
    let legacyApp: string;
    let brandedApp: string;
    let executable: string;
    let bundleId: string;
    let legacyBundleId: string;

    const prepareRename = (profile: 'prod' | 'test', legacyName?: string) => {
      mocks.appProfile = profile;
      executable = profile === 'test' ? 'KoniKoni Test' : 'KoniKoni';
      bundleId = profile === 'test' ? 'com.nextwork.test' : 'com.nextwork.app';
      legacyBundleId = bundleId;
      legacyApp = `/Applications/${legacyName ?? (profile === 'test' ? 'NextWork Test' : 'NextWork')}.app`;
      brandedApp = `/Applications/${executable}.app`;
      Object.defineProperty(process, 'resourcesPath', { value: `${legacyApp}/Contents/Resources` });
      attachResponders = [respondMountedAtVolumes];
      vi.spyOn(fs, 'existsSync').mockReturnValue(true);
      vi.mocked(fs.promises.lstat).mockResolvedValue({
        isDirectory: () => true, isSymbolicLink: () => false,
      } as fs.Stats);
      vi.spyOn(fs.promises, 'realpath').mockImplementation(async (value) => String(value));
      vi.mocked(fs.promises.readdir).mockResolvedValue([`${executable}.app`] as never);
      execOverride = (cmd) => {
        if (cmd.startsWith('plutil -extract CFBundleIdentifier raw')) {
          return { stdout: cmd.includes(`${legacyApp}/`) ? legacyBundleId : bundleId };
        }
        if (cmd.startsWith('plutil -extract CFBundleExecutable raw')) return { stdout: executable };
        return undefined;
      };
    };

    test.each([
      ['prod', 'x64'], ['prod', 'arm64'], ['test', 'x64'], ['test', 'arm64'],
    ] as const)('retires only the running legacy app after %s/%s installs successfully', async (profile, arch) => {
      Object.defineProperty(process, 'arch', { value: arch });
      vi.mocked(fs.promises.open).mockResolvedValue(fakeMachOFileHandle());
      prepareRename(profile);
      mocks.trashItem.mockImplementation(async () => {
        expect(mocks.relaunch).toHaveBeenCalledExactlyOnceWith({ execPath: `${brandedApp}/Contents/MacOS/${executable}` });
        expect(execCommands.some(cmd => cmd.startsWith('mv ')
          && cmd.includes(MAC_SWAP_STAGING_INFIX) && cmd.endsWith(`'${brandedApp}'`))).toBe(true);
        expect(execCommands).toContain(`plutil -extract CFBundleIdentifier raw '${brandedApp}/Contents/Info.plist'`);
        expect(fs.promises.access).toHaveBeenCalledWith(`${brandedApp}/Contents/MacOS/${executable}`, fs.constants.X_OK);
      });

      await installUpdate(DMG_PATH);

      expect(mocks.trashItem).toHaveBeenCalledExactlyOnceWith(legacyApp);
      expect(mocks.relaunch).toHaveBeenCalledExactlyOnceWith({ execPath: `${brandedApp}/Contents/MacOS/${executable}` });
      expect(mocks.quit).toHaveBeenCalledOnce();
      expect(fs.promises.rm).not.toHaveBeenCalledWith(legacyApp, expect.anything());
    });

    test('accepts the older production NextClaw identity', async () => {
      prepareRename('prod', 'NextClaw');
      legacyBundleId = 'com.nextclaw.app';
      await installUpdate(DMG_PATH);
      expect(mocks.trashItem).toHaveBeenCalledExactlyOnceWith(legacyApp);
    });

    test.each(['prod', 'test'] as const)('never retires another channel during a %s update', async profile => {
      prepareRename(profile);
      legacyBundleId = profile === 'prod' ? 'com.nextwork.test' : 'com.nextwork.app';
      await installUpdate(DMG_PATH);
      expect(mocks.trashItem).not.toHaveBeenCalled();
    });

    test('preserves an unrecognized app name even with an owned bundle ID', async () => {
      prepareRename('prod', 'Other');
      await installUpdate(DMG_PATH);
      expect(mocks.trashItem).not.toHaveBeenCalled();
    });

    test.each(['legacy', 'target'] as const)('does not retire a %s symlink', async which => {
      prepareRename('prod');
      vi.mocked(fs.promises.lstat).mockImplementation(async value => ({
        isDirectory: () => true,
        isSymbolicLink: () => String(value) === (which === 'legacy' ? legacyApp : brandedApp),
      }) as fs.Stats);
      await installUpdate(DMG_PATH);
      expect(mocks.trashItem).not.toHaveBeenCalled();
    });

    test.each(['same-target', 'different-parent'] as const)('rejects unsafe real paths: %s', async scenario => {
      prepareRename('prod');
      vi.mocked(fs.promises.realpath).mockImplementation(async value => String(value) === legacyApp
        ? (scenario === 'same-target' ? brandedApp : '/Other/NextWork.app') : String(value));
      await installUpdate(DMG_PATH);
      expect(mocks.trashItem).not.toHaveBeenCalled();
    });

    test('preserves the old app if installed metadata cannot be verified', async () => {
      prepareRename('prod');
      const previousOverride = execOverride;
      execOverride = cmd => cmd.startsWith('plutil -extract CFBundleShortVersionString raw') && cmd.includes(brandedApp)
        ? { stdout: '1.0.0' } : previousOverride?.(cmd);
      await installUpdate(DMG_PATH);
      expect(mocks.trashItem).not.toHaveBeenCalled();
      expect(mocks.relaunch).toHaveBeenCalledExactlyOnceWith();
    });

    test('preserves the old app if the new executable is inaccessible', async () => {
      prepareRename('prod');
      vi.mocked(fs.promises.access).mockImplementation(async value => {
        if (String(value).includes('/Contents/MacOS/')) throw new Error('Not executable');
      });
      await installUpdate(DMG_PATH);
      expect(mocks.trashItem).not.toHaveBeenCalled();
    });

    test('does not retire or relaunch when staging fails', async () => {
      prepareRename('prod');
      const previousOverride = execOverride;
      execOverride = cmd => cmd.startsWith('cp -R') ? { error: new Error('Disk full') } : previousOverride?.(cmd);
      failPrivilegedInstall('User canceled');
      await expect(installUpdate(DMG_PATH)).rejects.toThrow();
      expect(mocks.trashItem).not.toHaveBeenCalled();
      expect(mocks.relaunch).not.toHaveBeenCalled();
    });

    test('rejects the wrong architecture without retiring the old app', async () => {
      prepareRename('prod');
      Object.defineProperty(process, 'arch', { value: 'arm64' });
      vi.mocked(fs.promises.open).mockResolvedValue(fakeMachOFileHandle('x86_64'));
      await expect(installUpdate(DMG_PATH)).rejects.toThrow(/arch-mismatch/);
      expect(mocks.trashItem).not.toHaveBeenCalled();
    });

    test('preserves the old app if explicit relaunch scheduling fails', async () => {
      prepareRename('prod');
      mocks.relaunch.mockImplementationOnce(() => { throw new Error('Cannot schedule relaunch'); });
      await installUpdate(DMG_PATH);
      expect(mocks.trashItem).not.toHaveBeenCalled();
      expect(mocks.relaunch).toHaveBeenLastCalledWith();
      expect(mocks.quit).toHaveBeenCalledOnce();
    });

    test('preserves the old app if its ownership metadata cannot be read', async () => {
      prepareRename('prod');
      const previousOverride = execOverride;
      execOverride = cmd => cmd.startsWith('plutil ') && cmd.includes(`${legacyApp}/`)
        ? { error: new Error('Unreadable metadata') } : previousOverride?.(cmd);
      await installUpdate(DMG_PATH);
      expect(mocks.trashItem).not.toHaveBeenCalled();
      expect(mocks.relaunch).toHaveBeenCalledExactlyOnceWith({ execPath: `${brandedApp}/Contents/MacOS/${executable}` });
    });

    test('still launches the new app when moving the old app to Trash fails', async () => {
      prepareRename('test');
      mocks.trashItem.mockRejectedValue(new Error('Permission denied'));
      await installUpdate(DMG_PATH);
      expect(mocks.relaunch).toHaveBeenCalledExactlyOnceWith({ execPath: `${brandedApp}/Contents/MacOS/${executable}` });
      expect(mocks.quit).toHaveBeenCalledOnce();
    });
  });

  test('detaches the stale attachment and retries with an explicit mount point', async () => {
    attachResponders = [respondNoMount, respondMountedAtRequestedPoint];

    await installUpdate(DMG_PATH);

    expect(attachCommands).toHaveLength(2);
    expect(attachCommands[1]).toContain('-mountpoint');
    expect(attachCommands[1]).toContain(`${USER_DATA}/updates/mnt-`);
    // Stale attachment from the failed first attach is torn down before the retry.
    expect(detachCommands.some((cmd) => cmd.includes('/dev/disk4'))).toBe(true);
    // Retry 路径同样走进程内 swap（见 happy path 用例注释）。
    expect(cpMocks.spawn).not.toHaveBeenCalledWith(
      '/bin/sh',
      [expect.stringContaining('nextwork-mac-update-')],
      expect.anything(),
    );
    expect(execCommands.some((cmd) => isSwapInCommand(cmd))).toBe(true);
    expect(mocks.relaunch).toHaveBeenCalled();
    expect(mocks.quit).toHaveBeenCalledOnce();
    // The explicit mount point directory is removed after detach.
    expect(fs.promises.rmdir).toHaveBeenCalled();
    expect(mocks.openPath).not.toHaveBeenCalled();
  });

  test('opens the DMG in Finder and rejects when the volume never mounts', async () => {
    attachResponders = [respondNoMount, respondNoMount];
    mocks.openPath.mockResolvedValue('');

    await expect(installUpdate(DMG_PATH)).rejects.toThrow(
      APP_UPDATE_INSTALL_MOUNT_FAILED_ERROR,
    );

    expect(attachCommands).toHaveLength(2);
    expect(mocks.openPath).toHaveBeenCalledWith(DMG_PATH);
    expect(detachCommands.length).toBeGreaterThan(0);
    expect(fs.promises.rmdir).toHaveBeenCalled();
    expect(mocks.quit).not.toHaveBeenCalled();
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });

  test('falls back to revealing the DMG when Finder cannot open it', async () => {
    attachResponders = [respondNoMount, respondNoMount];
    mocks.openPath.mockResolvedValue('No application knows how to open this file.');

    await expect(installUpdate(DMG_PATH)).rejects.toThrow(
      APP_UPDATE_INSTALL_MOUNT_FAILED_ERROR,
    );

    expect(mocks.showItemInFolder).toHaveBeenCalledWith(DMG_PATH);
  });

  test('leaves the current app untouched when the staging copy fails everywhere', async () => {
    attachResponders = [respondMountedAtVolumes];
    execOverride = (cmd) =>
      cmd.startsWith('cp -R') ? { error: new Error('No space left on device') } : undefined;
    failPrivilegedInstall('execution error: User canceled. (-128)');

    await expect(swapInstallMacApp(SOURCE_APP, TARGET_APP)).rejects.toThrow(
      /update-install-perms[\s\S]*untouched/,
    );

    // The current install is never moved or deleted.
    expect(execCommands.some((cmd) => cmd.startsWith(`mv '${TARGET_APP}'`))).toBe(false);
    expect(execCommands.some((cmd) => cmd.startsWith('rm -rf'))).toBe(false);
    // The failed staging copy is cleaned up.
    expect(fs.promises.rm).toHaveBeenCalledWith(
      expect.stringContaining(MAC_SWAP_STAGING_INFIX),
      { recursive: true, force: true },
    );
    expect(mocks.quit).not.toHaveBeenCalled();
  });

  test('rolls back the backup and retries with privileges when the swap-in fails', async () => {
    execOverride = (cmd) => (isSwapInCommand(cmd) ? { error: new Error('swap blocked') } : undefined);

    await swapInstallMacApp(SOURCE_APP, TARGET_APP);

    const swapIndex = execCommands.findIndex(isSwapInCommand);
    const rollbackIndex = execCommands.findIndex(isRollbackCommand);
    expect(swapIndex).toBeGreaterThanOrEqual(0);
    expect(rollbackIndex).toBeGreaterThan(swapIndex);
    expect(cpMocks.execFile).toHaveBeenCalledOnce();
    expect(mocks.relaunch).not.toHaveBeenCalled();
    expect(mocks.quit).not.toHaveBeenCalled();
  });

  test('reports rolled back when the privileged swap also fails after a rollback', async () => {
    execOverride = (cmd) => (isSwapInCommand(cmd) ? { error: new Error('swap blocked') } : undefined);
    failPrivilegedInstall(
      `execution error: 该命令退出时状态为非零。 (${MAC_SWAP_ROLLED_BACK_EXIT_CODE})`,
    );

    await expect(swapInstallMacApp(SOURCE_APP, TARGET_APP)).rejects.toThrow(/update-install-perms[\s\S]*rolled-back/);

    expect(mocks.quit).not.toHaveBeenCalled();
  });

  test('skips the backup step when no app exists at the target path', async () => {
    const enoent = Object.assign(new Error('not found'), { code: 'ENOENT' });
    vi.mocked(fs.promises.lstat).mockRejectedValue(enoent);

    await swapInstallMacApp(SOURCE_APP, TARGET_APP);

    expect(execCommands.some((cmd) => cmd.startsWith(`mv '${TARGET_APP}'`))).toBe(false);
    expect(execCommands.findIndex(isSwapInCommand)).toBeGreaterThanOrEqual(0);
    expect(mocks.quit).not.toHaveBeenCalled();
  });

  test('surfaces the backup path when the rollback itself fails', async () => {
    execOverride = (cmd) => {
      if (isSwapInCommand(cmd)) {
        return { error: new Error('swap blocked') };
      }
      if (isRollbackCommand(cmd)) {
        return { error: new Error('rollback blocked') };
      }
      return undefined;
    };

    await expect(swapInstallMacApp(SOURCE_APP, TARGET_APP)).rejects.toThrow(
      /update-install-swap-stranded: .*\.backup-/,
    );

    // No privileged retry on a stranded backup: the filesystem state is unexpected.
    expect(cpMocks.execFile).not.toHaveBeenCalled();
    expect(mocks.quit).not.toHaveBeenCalled();
  });

  test('cleans up leftover staging and backup directories before installing', async () => {
    applicationsEntries = [
      `.NextWork.app${MAC_SWAP_STAGING_INFIX}1`,
      `.NextWork.app${MAC_SWAP_BACKUP_INFIX}2`,
      'NextWork.app',
      'Other.app',
    ];

    await swapInstallMacApp(SOURCE_APP, TARGET_APP);

    expect(fs.promises.rm).toHaveBeenCalledWith(
      `/Applications/.NextWork.app${MAC_SWAP_STAGING_INFIX}1`,
      { recursive: true, force: true },
    );
    expect(fs.promises.rm).toHaveBeenCalledWith(
      `/Applications/.NextWork.app${MAC_SWAP_BACKUP_INFIX}2`,
      { recursive: true, force: true },
    );
    expect(fs.promises.rm).not.toHaveBeenCalledWith('/Applications/Other.app', expect.anything());
    expect(mocks.quit).not.toHaveBeenCalled();
  });

  test('passes the composite swap command to osascript for the privileged path', async () => {
    execOverride = (cmd) =>
      cmd.startsWith('cp -R') ? { error: new Error('Operation not permitted') } : undefined;

    await swapInstallMacApp(SOURCE_APP, TARGET_APP);

    expect(cpMocks.execFile).toHaveBeenCalledOnce();
    const [file, args] = cpMocks.execFile.mock.calls[0] as [string, string[]];
    expect(file).toBe('osascript');
    expect(args[0]).toBe('-e');
    expect(args[1]).toContain('do shell script "');
    expect(args[1]).toContain('with administrator privileges');
    expect(args[1]).toContain('cp -R ');
    expect(args[1]).toContain(`exit ${MAC_SWAP_ROLLED_BACK_EXIT_CODE}`);
    expect(mocks.quit).not.toHaveBeenCalled();
  });
});

describe('update download cache', () => {
  let tmpDir: string;
  const originalPlatform = process.platform;

  beforeEach(() => {
    // 这里的 fixture 是 macOS 的 .dmg 包，而 downloadUpdate 在 win32 上会强制
    // Windows 安装包 URL 策略（只认 .exe），不钉平台就会在 Windows 宿主上被
    // update-url-untrusted 拦掉。本 describe 测的是 userData 下的落盘命名。
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    mocks.getPath.mockReset();
    mocks.fetch.mockReset();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nextwork-update-download-test-'));
    mocks.getPath.mockImplementation((name: string) => {
      if (name === 'userData') return tmpDir;
      return tmpDir;
    });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  test('stores downloaded installers under userData updates with KoniKoni naming', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    mocks.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: {
        get: (name: string) => (name.toLowerCase() === 'content-length' ? String(bytes.length) : null),
      },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
    });

    const result = await downloadUpdate(
      'https://updates.example.com/NextWork.dmg',
      AppUpdateSource.Manual,
      vi.fn(),
    );

    const { filePath } = result;
    expect(path.dirname(filePath)).toBe(path.join(tmpDir, 'updates'));
    expect(path.basename(filePath)).toMatch(/^konikoni-update-manual-\d+\.dmg$/);
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.readFileSync(filePath)).toEqual(Buffer.from(bytes));
  });
});
