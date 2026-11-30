import { exec, execFile, spawn } from 'child_process';
import { app, session, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';

import {
  APP_UPDATE_DOWNLOAD_BUSY_ERROR,
  APP_UPDATE_DOWNLOAD_CANCELLED_ERROR,
  APP_UPDATE_DOWNLOAD_EMPTY_ERROR,
  APP_UPDATE_DOWNLOAD_HTTP_ERROR,
  APP_UPDATE_DOWNLOAD_INCOMPLETE_ERROR,
  APP_UPDATE_DOWNLOAD_NO_BODY_ERROR,
  APP_UPDATE_DOWNLOAD_TIMEOUT_ERROR,
  APP_UPDATE_DOWNLOAD_URL_INVALID_ERROR,
  APP_UPDATE_ELEVATION_DECLINED_ERROR,
  APP_UPDATE_INSTALL_ARCH_MISMATCH_ERROR,
  APP_UPDATE_INSTALL_BUNDLE_ID_MISMATCH_ERROR,
  APP_UPDATE_INSTALL_CMD_FAILED_ERROR,
  APP_UPDATE_INSTALL_EMPTY_ERROR,
  APP_UPDATE_INSTALL_LAUNCH_FAILED_ERROR,
  APP_UPDATE_INSTALL_METADATA_READ_ERROR,
  APP_UPDATE_INSTALL_MISSING_BUNDLE_ID_ERROR,
  APP_UPDATE_INSTALL_MISSING_EXECUTABLE_ERROR,
  APP_UPDATE_INSTALL_MISSING_VERSION_ERROR,
  APP_UPDATE_INSTALL_MOUNT_FAILED_ERROR,
  APP_UPDATE_INSTALL_NO_APP_BUNDLE_ERROR,
  APP_UPDATE_INSTALL_NOT_FOUND_ERROR,
  APP_UPDATE_INSTALL_PERMS_ERROR,
  APP_UPDATE_INSTALL_REFUSE_NO_METADATA_ERROR,
  APP_UPDATE_INSTALL_REFUSE_NOT_OWNED_ERROR,
  APP_UPDATE_INSTALL_SWAP_STRANDED_ERROR,
  APP_UPDATE_INSTALL_UNSUPPORTED_PLATFORM_ERROR,
  APP_UPDATE_INSTALL_VERSION_MISMATCH_ERROR,
  APP_UPDATE_MARKER_DETAIL_SEPARATOR,
  type AppUpdateSource,
} from '../../shared/appUpdate/constants';
import { APP_NAME, APP_PROFILE, APP_USER_MODEL_ID } from '../appConstants';
import { quitAppWithoutConfirmation } from './appQuitConfirmation';
import {
  AppUpdateUrlUntrustedError,
  assertOwnedWindowsInstallerChannel,
  assertTrustedWindowsInstallerUrl,
  WINDOWS_INSTALLER_URL_POLICY_VERSION,
  type WindowsInstallerUrlPolicyReceipt,
} from './appUpdateUrlPolicy';

export interface AppUpdateDownloadProgress {
  received: number;
  total: number | undefined;
  percent: number | undefined;
  speed: number | undefined;
}

export interface AppUpdateDownloadResult {
  filePath: string;
  windowsInstallerUrlPolicyReceipt?: WindowsInstallerUrlPolicyReceipt;
}

export const WindowsInstallerLauncherFallback = {
  None: 'none',
  WizardNoArgs: 'wizard-no-args',
} as const;

function formatDownloadUrlForLog(rawUrl: string): string {
  if (process.platform !== 'win32') {
    return rawUrl;
  }
  try {
    const url = new URL(rawUrl);
    return `${url.origin}${url.pathname}`;
  } catch {
    return '[invalid-url]';
  }
}

let activeDownloadController: AbortController | null = null;

export function cancelActiveDownload(): boolean {
  if (activeDownloadController) {
    console.log('[AppUpdate] Download cancelled by user');
    activeDownloadController.abort('cancelled');
    activeDownloadController = null;
    return true;
  }
  return false;
}

/** Escape a string for safe use as a single-quoted POSIX shell argument. */
function shellEscape(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

function execAsync(command: string, timeoutMs = 120_000): Promise<string> {
  return new Promise((resolve, reject) => {
    exec(command, { maxBuffer: 10 * 1024 * 1024, timeout: timeoutMs }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`${APP_UPDATE_INSTALL_CMD_FAILED_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${error.message}\n${stderr}`));
      } else {
        resolve(stdout.trim());
      }
    });
  });
}

async function readMacBundleMetadata(appBundlePath: string): Promise<{ bundleId: string; executable: string; version: string }> {
  const plistPath = path.join(appBundlePath, 'Contents', 'Info.plist');
  const [bundleId, executable, version] = await Promise.all([
    execAsync(`plutil -extract CFBundleIdentifier raw ${shellEscape(plistPath)}`, 15_000),
    execAsync(`plutil -extract CFBundleExecutable raw ${shellEscape(plistPath)}`, 15_000),
    execAsync(`plutil -extract CFBundleShortVersionString raw ${shellEscape(plistPath)}`, 15_000),
  ]);

  return {
    bundleId: bundleId.trim(),
    executable: executable.trim(),
    version: version.trim(),
  };
}

/**
 * Mach-O 头部魔数。fat（通用二进制）恒为大端存放头部；thin 文件按自身
 * 字节序存放，macOS 上实际出现的 x86_64/arm64 二进制都是小端，读出来因此
 * 是 MH_CIGAM（0xcefaedfe / 0xcffaedfe）。
 *
 * 这里刻意不用 `lipo -archs`：它属于 Xcode Command Line Tools，没装 CLT 的
 * 机器上 /usr/bin/lipo 只是个 stub，一执行就打印「No developer tools were
 * found, requesting install.」并退出非 0，把所有这类 Mac 卡死在校验这一步，
 * 更新永远装不上。自己读头部不依赖任何外部命令。
 */
const MACHO_MAGIC_32 = 0xfeedface;
const MACHO_MAGIC_64 = 0xfeedfacf;
const MACHO_CIGAM_32 = 0xcefaedfe;
const MACHO_CIGAM_64 = 0xcffaedfe;
const MACHO_MAGIC_FAT = 0xcafebabe;
const MACHO_MAGIC_FAT_64 = 0xcafebabf;

/** Mach-O cputype → 与 `lipo -archs` 相同的架构名。 */
const MACHO_CPU_TYPE_NAMES: Record<number, string> = {
  7: 'i386',
  0x01000007: 'x86_64',
  12: 'arm',
  0x0100000c: 'arm64',
  0x0200000c: 'arm64_32',
};

/** 头部最多几百字节，而主可执行文件可达数百 MB，所以只读开头这一段。 */
const MACHO_HEADER_SCAN_BYTES = 4096;

/** 通用二进制里合理 slice 数的上限，用来挡住损坏的长度字段。 */
const MACHO_FAT_SLICE_LIMIT = 64;

function machoArchitectureName(cpuType: number): string {
  return MACHO_CPU_TYPE_NAMES[cpuType] ?? `unknown-0x${cpuType.toString(16)}`;
}

/**
 * 解析 Mach-O 头部的架构列表。未识别的魔数与截断的头部按错误抛出，调用方
 * 会将其归类为「读不出更新包信息」，而不是静默当作架构不符。
 */
export function parseMachOArchitectures(header: Buffer): string[] {
  if (header.length < 8) {
    throw new Error('Mach-O header is truncated');
  }
  const magic = header.readUInt32BE(0);

  if (magic !== MACHO_MAGIC_FAT && magic !== MACHO_MAGIC_FAT_64) {
    // thin：魔数本身就说明了字节序。
    const littleEndian = magic === MACHO_CIGAM_32 || magic === MACHO_CIGAM_64;
    if (!littleEndian && magic !== MACHO_MAGIC_32 && magic !== MACHO_MAGIC_64) {
      throw new Error(`Unrecognized Mach-O magic 0x${magic.toString(16)}`);
    }
    const cpuType = littleEndian ? header.readUInt32LE(4) : header.readUInt32BE(4);
    return [machoArchitectureName(cpuType)];
  }

  // fat_arch 是 20 字节，fat_arch_64 是 32 字节；两者 cputype 都在条目首字段。
  const entrySize = magic === MACHO_MAGIC_FAT_64 ? 32 : 20;
  const sliceCount = header.readUInt32BE(4);
  if (sliceCount > MACHO_FAT_SLICE_LIMIT) {
    throw new Error(`Implausible fat Mach-O slice count ${sliceCount}`);
  }
  const architectures: string[] = [];
  for (let index = 0; index < sliceCount; index += 1) {
    const entryOffset = 8 + index * entrySize;
    if (entryOffset + 4 > header.length) {
      throw new Error('fat Mach-O header is truncated');
    }
    architectures.push(machoArchitectureName(header.readUInt32BE(entryOffset)));
  }
  return Array.from(new Set(architectures));
}

async function readMacExecutableArchitectures(appBundlePath: string, executable: string): Promise<string[]> {
  const executablePath = path.join(appBundlePath, 'Contents', 'MacOS', executable);
  let handle: Awaited<ReturnType<typeof fs.promises.open>> | null = null;
  try {
    handle = await fs.promises.open(executablePath, 'r');
    const header = Buffer.alloc(MACHO_HEADER_SCAN_BYTES);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return parseMachOArchitectures(header.subarray(0, bytesRead));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${APP_UPDATE_INSTALL_METADATA_READ_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${executablePath}: ${detail}`,
    );
  } finally {
    if (handle) {
      await handle.close().catch(() => {});
    }
  }
}

function getExpectedMacArch(): string {
  return process.arch === 'x64' ? 'x86_64' : process.arch;
}

function validateMacBundleMetadata(metadata: { bundleId: string; executable: string; version: string }, expectedVersion?: string): void {
  if (!metadata.version) {
    throw new Error(APP_UPDATE_INSTALL_MISSING_VERSION_ERROR);
  }
  if (expectedVersion && metadata.version !== expectedVersion) {
    throw new Error(
      `${APP_UPDATE_INSTALL_VERSION_MISMATCH_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${expectedVersion}/${metadata.version}`,
    );
  }
  if (!metadata.bundleId) {
    throw new Error(APP_UPDATE_INSTALL_MISSING_BUNDLE_ID_ERROR);
  }
  if (metadata.bundleId !== APP_USER_MODEL_ID) {
    throw new Error(
      `${APP_UPDATE_INSTALL_BUNDLE_ID_MISMATCH_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${APP_USER_MODEL_ID}/${metadata.bundleId}`,
    );
  }
  if (!metadata.executable) {
    throw new Error(APP_UPDATE_INSTALL_MISSING_EXECUTABLE_ERROR);
  }
}

const PROD_MAC_OWNED_BUNDLE_IDS = new Set(['com.nextwork.app', 'com.nextclaw.app']);
const TEST_MAC_OWNED_BUNDLE_IDS = new Set(['com.nextwork.test']);
const LEGACY_MAC_APP_BUNDLE_NAMES = APP_PROFILE === 'test' ? [] : ['NextWork.app', 'NextClaw.app'];

function getOwnedMacBundleIds(): Set<string> {
  return APP_PROFILE === 'test' ? TEST_MAC_OWNED_BUNDLE_IDS : PROD_MAC_OWNED_BUNDLE_IDS;
}

async function readExistingMacBundleMetadata(appBundlePath: string): Promise<{ bundleId: string; executable: string; version: string } | null> {
  if (!fs.existsSync(appBundlePath)) {
    return null;
  }

  try {
    return await readMacBundleMetadata(appBundlePath);
  } catch (error) {
    console.warn(`[AppUpdate] Failed to read existing macOS bundle metadata for ${appBundlePath}:`, error);
    return null;
  }
}

async function assertCanReplaceMacTarget(targetApp: string): Promise<void> {
  if (!fs.existsSync(targetApp)) {
    return;
  }

  const metadata = await readExistingMacBundleMetadata(targetApp);
  if (!metadata) {
    throw new Error(
      `${APP_UPDATE_INSTALL_REFUSE_NO_METADATA_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${targetApp}`,
    );
  }

  if (getOwnedMacBundleIds().has(metadata.bundleId)) {
    console.log(`[AppUpdate] Target app ownership verified: ${targetApp}, bundleId=${metadata.bundleId}`);
    return;
  }

  throw new Error(
    `${APP_UPDATE_INSTALL_REFUSE_NOT_OWNED_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${targetApp} (${metadata.bundleId || 'unknown'})`,
  );
}

async function filterOwnedMacCleanupApps(candidates: string[], targetApp: string): Promise<string[]> {
  const ownedBundleIds = getOwnedMacBundleIds();
  const cleanupApps: string[] = [];

  for (const candidate of Array.from(new Set(candidates))) {
    if (candidate === targetApp || !fs.existsSync(candidate)) {
      continue;
    }

    const metadata = await readExistingMacBundleMetadata(candidate);
    if (!metadata) {
      console.warn(`[AppUpdate] Skipping macOS cleanup for ${candidate}: no readable app metadata`);
      continue;
    }

    if (!ownedBundleIds.has(metadata.bundleId)) {
      console.warn(
        `[AppUpdate] Skipping macOS cleanup for ${candidate}: bundleId ${metadata.bundleId || 'unknown'} is not owned by ${APP_USER_MODEL_ID}`,
      );
      continue;
    }

    console.log(`[AppUpdate] macOS cleanup ownership verified: ${candidate}, bundleId=${metadata.bundleId}`);
    cleanupApps.push(candidate);
  }

  return cleanupApps;
}

function safeRealpath(candidate: string): string | null {
  try {
    return fs.realpathSync.native(candidate);
  } catch {
    return null;
  }
}

function collectMacInstallDirs(currentAppPath: string | null): string[] {
  const dirs = new Set<string>();
  const addDir = (candidate: string | null) => {
    if (!candidate) return;
    dirs.add(candidate);
    const resolved = safeRealpath(candidate);
    if (resolved) dirs.add(resolved);
  };

  addDir(currentAppPath ? path.dirname(currentAppPath) : null);
  addDir('/Applications');
  addDir(path.join(app.getPath('home'), 'Applications'));

  return Array.from(dirs);
}

function collectMacCleanupApps(sourceBundleName: string, currentAppPath: string | null, targetApp: string): string[] {
  const cleanupApps = new Set<string>();

  if (currentAppPath && currentAppPath !== targetApp) {
    cleanupApps.add(currentAppPath);
  }

  for (const installDir of collectMacInstallDirs(currentAppPath)) {
    const brandedTarget = path.join(installDir, sourceBundleName);
    if (brandedTarget !== targetApp) {
      cleanupApps.add(brandedTarget);
    }

    for (const legacyName of LEGACY_MAC_APP_BUNDLE_NAMES) {
      const legacyPath = path.join(installDir, legacyName);
      if (legacyPath !== targetApp) {
        cleanupApps.add(legacyPath);
      }
    }
  }

  return Array.from(cleanupApps);
}

async function resolveMacInstallPaths(sourceBundleName: string): Promise<{ currentAppPath: string | null; targetApp: string }> {
  const currentAppPathCandidate = path.resolve(process.resourcesPath, '..', '..');
  const currentAppPath = currentAppPathCandidate.endsWith('.app') ? currentAppPathCandidate : null;
  const currentParentDir = currentAppPath ? path.dirname(currentAppPath) : '/Applications';
  const targetApp = path.join(currentParentDir, sourceBundleName);
  await assertCanReplaceMacTarget(targetApp);
  // cleanupApps 链路（collect/filter/replaceCommand）随 post-quit helper 一起退役
  // （2026-11-20：孤儿进程不可靠，见 installMacDmg 内注释）。不再为换包计算
  // 清理清单；旧名字 bundle 的清理交由 swap 机制的 cleanupSwapLeftovers 及
  // 后续独立需求处理。函数群保留但无人接线。

  return {
    currentAppPath,
    targetApp,
  };
}

function buildMacReplaceCommand(sourceApp: string, targetApp: string, cleanupApps: string[]): string {
  const removals = Array.from(new Set([...cleanupApps, targetApp]));
  return `${removals.map((candidate) => `rm -rf ${shellEscape(candidate)}`).join(' && ')} && cp -R ${shellEscape(sourceApp)} ${shellEscape(targetApp)}`;
}

async function scheduleMacPostQuitInstall(options: {
  sourceApp: string;
  targetApp: string;
  targetExecutable: string;
  cleanupApps: string[];
  mountPoint: string;
  dmgPath: string;
}): Promise<void> {
  const helperId = Date.now();
  const helperScriptPath = path.join(app.getPath('temp'), `konikoni-mac-update-${helperId}.sh`);
  const helperLogPath = path.join(app.getPath('temp'), `konikoni-mac-update-${helperId}.log`);
  const replaceCommand = buildMacReplaceCommand(options.sourceApp, options.targetApp, options.cleanupApps);
  const appleScript = `do shell script ${JSON.stringify(replaceCommand)} with administrator privileges`;

  // macOS 把每个 app 的图标位图缓存进 Dock 自己的文件：
  // DARWIN_USER_CACHE_DIR/com.apple.dock.iconcache。DARWIN_USER_CACHE_DIR 就是
  // /private/var/folders/<xx>/<yyy>/ 下与 "T" 同级的 "C" 目录，而 app.getPath('temp')
  // 正是 "T"，所以同级推导即可，不必去扫目录树。
  //
  // 为什么非清不可：替换 bundle 之后这条缓存仍是旧的，Dock 会把 app 画成一块空白
  // 白色占位；而 Finder 和 NSWorkspace 都能正常解析出图标 —— 现场看起来完全像
  // 「打包把图标弄丢了」，会把人耗在 icns / Info.plist / LaunchServices 上。
  // 另外 `killall Dock` 单独不管用：缓存文件不随 Dock 进程退出而重建，必须先删文件。
  // 2026-10-14 线上更新后 Dock 图标变白即此因。
  const darwinUserCacheDir = path.join(path.dirname(app.getPath('temp')), 'C');
  const dockIconCachePath = path.join(darwinUserCacheDir, 'com.apple.dock.iconcache');

  const script = [
    '#!/bin/sh',
    'set +e',
    `LOG=${shellEscape(helperLogPath)}`,
    `APP_PID=${process.pid}`,
    `MOUNT_POINT=${shellEscape(options.mountPoint)}`,
    `DMG_PATH=${shellEscape(options.dmgPath)}`,
    `TARGET_APP=${shellEscape(options.targetApp)}`,
    `TARGET_EXECUTABLE=${shellEscape(options.targetExecutable)}`,
    `TARGET_APP_PATTERN=${shellEscape(options.targetApp)}`,
    'log() { printf "[%s] %s\\n" "$(date \'+%Y-%m-%d %H:%M:%S\')" "$*" >> "$LOG"; }',
    'log "helper started"',
    'wait_for_quiet_exit() {',
    '  deadline=$(( $(date +%s) + 120 ))',
    '  while [ "$(date +%s)" -lt "$deadline" ]; do',
    '    if ! kill -0 "$APP_PID" 2>/dev/null; then',
    '      return 0',
    '    fi',
    '    sleep 0.5',
    '  done',
    '  return 1',
    '}',
    'if ! wait_for_quiet_exit; then',
    '  log "app did not exit cleanly; aborting install"',
    '  exit 1',
    'fi',
    'sleep 1',
    // Only the main app PID gates completion now (it always exits via the
    // cleanup watchdog even on a hung shutdown). Chromium helper processes
    // from the old bundle — whose executable paths live under the app bundle
    // and therefore match TARGET_APP_PATTERN — can outlive `app.exit()` on
    // macOS, so forcibly clear any leftovers before replacing the bundle.
    'log "clearing leftover processes matching $TARGET_APP_PATTERN"',
    'pkill -9 -f "$TARGET_APP_PATTERN" >/dev/null 2>&1 || true',
    'sleep 1',
    `log "copying app bundle from ${options.sourceApp} to ${options.targetApp}"`,
    `${replaceCommand} >> "$LOG" 2>&1`,
    'copy_status=$?',
    'if [ "$copy_status" -ne 0 ]; then',
    '  log "normal copy failed with status $copy_status; requesting admin privileges"',
    `  osascript -e ${shellEscape(appleScript)} >> "$LOG" 2>&1`,
    '  copy_status=$?',
    'fi',
    'if [ "$copy_status" -ne 0 ]; then',
    '  log "install failed with status $copy_status"',
    '  hdiutil detach "$MOUNT_POINT" -force >> "$LOG" 2>&1',
    '  exit "$copy_status"',
    'fi',
    'log "copy succeeded"',
    'sync',
    'sleep 2',
    'hdiutil detach "$MOUNT_POINT" -force >> "$LOG" 2>&1',
    'rm -f "$DMG_PATH" >> "$LOG" 2>&1',
    // Bumping the bundle while leaving Dock's cached icon bitmap in place makes
    // the new app show up as a blank white placeholder. Drop the cache file and
    // restart the Dock before relaunching so the fresh icon gets picked up.
    `DOCK_ICON_CACHE=${shellEscape(dockIconCachePath)}`,
    'log "clearing Dock icon cache: $DOCK_ICON_CACHE"',
    'rm -f "$DOCK_ICON_CACHE" >> "$LOG" 2>&1',
    'killall Dock >> "$LOG" 2>&1',
    'sleep 1',
    'RELAUNCH_EXECUTABLE="$TARGET_APP/Contents/MacOS/$TARGET_EXECUTABLE"',
    'log "relaunching app executable: $RELAUNCH_EXECUTABLE"',
    '"$RELAUNCH_EXECUTABLE" >> "$LOG" 2>&1 &',
    'log "helper finished"',
  ].join('\n');

  await fs.promises.writeFile(helperScriptPath, script, { mode: 0o700 });
  await fs.promises.chmod(helperScriptPath, 0o700);
  console.log(`[AppUpdate] Scheduling macOS post-quit installer: ${helperScriptPath}`);
  console.log(`[AppUpdate] Helper log: ${helperLogPath}`);

  const child = spawn('/bin/sh', [helperScriptPath], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

/** Minimum interval between progress IPC events (ms). */
const PROGRESS_THROTTLE_MS = 200;

/** Abort download if no data received for this duration (ms). */
const DOWNLOAD_INACTIVITY_TIMEOUT_MS = 60_000;

export async function downloadUpdate(
  url: string,
  source: AppUpdateSource,
  onProgress: (progress: AppUpdateDownloadProgress) => void,
): Promise<AppUpdateDownloadResult> {
  if (activeDownloadController) {
    throw new Error(APP_UPDATE_DOWNLOAD_BUSY_ERROR);
  }

  let validatedWindowsInputUrl: URL | null = null;
  if (process.platform === 'win32') {
    try {
      validatedWindowsInputUrl = assertTrustedWindowsInstallerUrl(url);
    } catch (error) {
      const reason = error instanceof AppUpdateUrlUntrustedError
        ? error.reason
        : 'unknown';
      console.error(`[AppUpdate] Rejected unsafe Windows installer URL, reason=${reason}`);
      throw error;
    }
    // 第二道闸与 coordinator 的 getPlatformDownloadUrl 对齐：下载入口不止一个，
    // 只堵主路径会漏。渠道错了就在这里停下，别浪费一次 550MB 的下载。
    try {
      assertOwnedWindowsInstallerChannel(url, APP_PROFILE);
    } catch (error) {
      console.error(
        `[AppUpdate] Rejected Windows installer from another channel: ${formatDownloadUrlForLog(url)}, appProfile=${APP_PROFILE}`,
      );
      throw error;
    }
  }

  console.log(`[AppUpdate] Starting download: ${formatDownloadUrlForLog(url)}`);

  // Validate URL
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error(`${APP_UPDATE_DOWNLOAD_URL_INVALID_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${url}`);
  }

  const ext = path.extname(parsedUrl.pathname) || (process.platform === 'darwin' ? '.dmg' : '.exe');
  const updateDir = path.join(app.getPath('userData'), 'updates');
  const ts = Date.now();
  const downloadPath = path.join(updateDir, `konikoni-update-${source}-${ts}${ext}.download`);
  const finalPath = path.join(updateDir, `konikoni-update-${source}-${ts}${ext}`);

  console.log(`[AppUpdate] Temp path: ${downloadPath}`);
  console.log(`[AppUpdate] Final path: ${finalPath}`);

  const controller = new AbortController();
  activeDownloadController = controller;

  let writeStream: fs.WriteStream | null = null;
  let inactivityTimer: ReturnType<typeof setTimeout> | null = null;

  const clearInactivityTimer = () => {
    if (inactivityTimer) {
      clearTimeout(inactivityTimer);
      inactivityTimer = null;
    }
  };

  const resetInactivityTimer = () => {
    clearInactivityTimer();
    inactivityTimer = setTimeout(() => {
      console.error('[AppUpdate] Download inactivity timeout (60s), aborting');
      controller.abort('timeout');
    }, DOWNLOAD_INACTIVITY_TIMEOUT_MS);
  };

  try {
    const response = await session.defaultSession.fetch(url, {
      signal: controller.signal,
      // Electron documents Response.url as unreliable for session.fetch().
      // Reject Windows redirects so the validated input remains the download
      // source without relying on that field for final-URL provenance.
      ...(process.platform === 'win32' ? { redirect: 'error' as const } : {}),
    });

    console.log(`[AppUpdate] HTTP response: ${response.status} ${response.statusText}`);

    if (!response.ok) {
      throw new Error(`${APP_UPDATE_DOWNLOAD_HTTP_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${response.status}`);
    }

    if (!response.body) {
      throw new Error(APP_UPDATE_DOWNLOAD_NO_BODY_ERROR);
    }

    const totalHeader = response.headers.get('content-length');
    const total = totalHeader ? Number(totalHeader) : undefined;
    console.log(`[AppUpdate] Content-Length: ${totalHeader ?? 'unknown'}`);

    let received = 0;
    let lastSpeedTime = Date.now();
    let lastSpeedBytes = 0;
    let currentSpeed: number | undefined = undefined;
    let lastProgressTime = 0;

    const emitProgress = () => {
      onProgress({
        received,
        total: total && Number.isFinite(total) ? total : undefined,
        percent: total && Number.isFinite(total) ? received / total : undefined,
        speed: currentSpeed,
      });
    };

    // Emit initial progress
    emitProgress();

    await fs.promises.mkdir(updateDir, { recursive: true });
    writeStream = fs.createWriteStream(downloadPath);

    const nodeStream = Readable.fromWeb(response.body as any);

    // Start inactivity timer
    resetInactivityTimer();

    nodeStream.on('data', (chunk: Buffer) => {
      received += chunk.length;

      // Reset inactivity timer on each chunk
      resetInactivityTimer();

      // Calculate speed with 1-second window
      const now = Date.now();
      const elapsed = now - lastSpeedTime;
      if (elapsed >= 1000) {
        currentSpeed = ((received - lastSpeedBytes) / elapsed) * 1000;
        lastSpeedTime = now;
        lastSpeedBytes = received;
      }

      // Throttle progress events to avoid flooding IPC channel
      if (now - lastProgressTime >= PROGRESS_THROTTLE_MS) {
        lastProgressTime = now;
        emitProgress();
      }
    });

    await pipeline(nodeStream, writeStream);
    writeStream = null;
    clearInactivityTimer();

    // Validate downloaded file
    const stat = await fs.promises.stat(downloadPath);
    console.log(`[AppUpdate] Download complete: ${stat.size} bytes`);

    if (stat.size === 0) {
      throw new Error(APP_UPDATE_DOWNLOAD_EMPTY_ERROR);
    }
    if (total && Number.isFinite(total) && stat.size !== total) {
      throw new Error(
        `${APP_UPDATE_DOWNLOAD_INCOMPLETE_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${total}/${stat.size}`,
      );
    }

    // Rename to final path (atomic on same filesystem)
    await fs.promises.rename(downloadPath, finalPath);
    console.log(`[AppUpdate] File saved to: ${finalPath}`);

    // Emit final 100% progress
    onProgress({
      received,
      total: total && Number.isFinite(total) ? total : received,
      percent: 1,
      speed: currentSpeed,
    });

    return {
      filePath: finalPath,
      ...(validatedWindowsInputUrl
        ? {
            windowsInstallerUrlPolicyReceipt: {
              policyVersion: WINDOWS_INSTALLER_URL_POLICY_VERSION,
              inputOrigin: validatedWindowsInputUrl.origin,
              finalOrigin: validatedWindowsInputUrl.origin,
            },
          }
        : {}),
    };
  } catch (error) {
    clearInactivityTimer();
    console.error('[AppUpdate] Download error:', error);

    // Clean up partial download
    try {
      if (writeStream) {
        writeStream.destroy();
      }
      await fs.promises.unlink(downloadPath).catch(() => {});
    } catch {
      // Ignore cleanup errors
    }

    if (controller.signal.aborted) {
      if (controller.signal.reason === 'timeout') {
        throw new Error(APP_UPDATE_DOWNLOAD_TIMEOUT_ERROR);
      }
      throw new Error(APP_UPDATE_DOWNLOAD_CANCELLED_ERROR);
    }
    throw error;
  } finally {
    activeDownloadController = null;
  }
}

export interface InstallUpdateOptions {
  /** macOS only: ensure the mounted app bundle is the version returned by update API. */
  expectedVersion?: string;
  /** Windows only: forward /NoDefenderExclusion to the installer (enterprise opt-out). */
  noDefenderExclusion?: boolean;
}

export async function installUpdate(
  filePath: string,
  options?: InstallUpdateOptions,
): Promise<void> {
  console.log(`[AppUpdate] Installing update from: ${filePath}`);
  console.log(`[AppUpdate] Platform: ${process.platform}, Arch: ${process.arch}`);
  if (options?.expectedVersion) {
    console.log(`[AppUpdate] Expected target version: ${options.expectedVersion}`);
  }

  // Verify the file exists before attempting install
  try {
    const stat = await fs.promises.stat(filePath);
    console.log(`[AppUpdate] Installer file size: ${stat.size} bytes`);
    if (stat.size === 0) {
      throw new Error(APP_UPDATE_INSTALL_EMPTY_ERROR);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(APP_UPDATE_INSTALL_NOT_FOUND_ERROR);
    }
    throw error;
  }

  if (process.platform === 'darwin') {
    return installMacDmg(filePath, options?.expectedVersion);
  }
  if (process.platform === 'win32') {
    return installWindowsNsis(filePath, options);
  }
  throw new Error(APP_UPDATE_INSTALL_UNSUPPORTED_PLATFORM_ERROR);
}

/** Prefix of explicit DMG mount point directories under userData/updates. */
export const MAC_UPDATE_MOUNT_DIR_PREFIX = 'mnt-';

const HDIUTIL_ATTACH_TIMEOUT_MS = 60_000;
const HDIUTIL_DETACH_TIMEOUT_MS = 30_000;

export interface HdiutilAttachParseResult {
  mountPoint?: string;
  devEntries: string[];
}

/**
 * Parse `hdiutil attach -plist` output (converted to JSON). hdiutil exits 0
 * even when the image attaches but the volume fails to mount; that case shows
 * up as entities without any mount-point and is reported as data rather than
 * an error. Entity order is not device order, so callers must not assume
 * devEntries[0] is the root device.
 */
export function parseHdiutilAttachOutput(json: string): HdiutilAttachParseResult {
  const devEntries: string[] = [];
  let mountPoint: string | undefined;
  try {
    const data = JSON.parse(json) as { 'system-entities'?: unknown };
    const entities = Array.isArray(data['system-entities']) ? data['system-entities'] : [];
    for (const entity of entities) {
      if (typeof entity !== 'object' || entity === null) {
        continue;
      }
      const record = entity as Record<string, unknown>;
      const dev = record['dev-entry'];
      if (typeof dev === 'string' && dev) {
        devEntries.push(dev);
      }
      const mp = record['mount-point'];
      if (!mountPoint && typeof mp === 'string' && mp) {
        mountPoint = mp;
      }
    }
  } catch {
    // Malformed output is handled by callers as "no mount point".
  }
  return { mountPoint, devEntries };
}

/**
 * Extract the dev entries of an attached image from `hdiutil info -plist`
 * output (converted to JSON), matched by image path.
 */
export function findAttachedDevEntries(json: string, imagePath: string): string[] {
  try {
    const data = JSON.parse(json) as { images?: unknown };
    const images = Array.isArray(data.images) ? data.images : [];
    for (const image of images) {
      if (typeof image !== 'object' || image === null) {
        continue;
      }
      const record = image as Record<string, unknown>;
      if (record['image-path'] !== imagePath) {
        continue;
      }
      const entities = Array.isArray(record['system-entities']) ? record['system-entities'] : [];
      const devEntries: string[] = [];
      for (const entity of entities) {
        const dev =
          typeof entity === 'object' && entity !== null
            ? (entity as Record<string, unknown>)['dev-entry']
            : undefined;
        if (typeof dev === 'string' && dev) {
          devEntries.push(dev);
        }
      }
      if (devEntries.length) {
        return devEntries;
      }
    }
  } catch {
    // Best-effort lookup for cleanup only.
  }
  return [];
}

/**
 * Parse `hdiutil info -plist` (converted to JSON) into a flat list of
 * { imagePath, devEntries, mountPoint } records, one per attached image.
 * Used by the pre-attach sweep for leftover attachments from failed installs.
 */
export function parseHdiutilInfoImages(json: string): Array<{ imagePath: string; devEntries: string[]; mountPoint: string | null }> {
  const results: Array<{ imagePath: string; devEntries: string[]; mountPoint: string | null }> = [];
  try {
    const data = JSON.parse(json) as { images?: unknown };
    const images = Array.isArray(data.images) ? data.images : [];
    for (const image of images) {
      if (typeof image !== 'object' || image === null) {
        continue;
      }
      const record = image as Record<string, unknown>;
      const imagePath = record['image-path'];
      if (typeof imagePath !== 'string' || !imagePath) {
        continue;
      }
      const devEntries: string[] = [];
      let mountPoint: string | null = null;
      const entities = Array.isArray(record['system-entities']) ? record['system-entities'] : [];
      for (const entity of entities) {
        if (typeof entity !== 'object' || entity === null) {
          continue;
        }
        const entityRecord = entity as Record<string, unknown>;
        const dev = entityRecord['dev-entry'];
        if (typeof dev === 'string' && dev) {
          devEntries.push(dev);
        }
        const mp = entityRecord['mount-point'];
        if (!mountPoint && typeof mp === 'string' && mp) {
          mountPoint = mp;
        }
      }
      results.push({ imagePath, devEntries, mountPoint });
    }
  } catch {
    // Malformed output: return whatever parsed so far.
  }
  return results;
}

/**
 * Pre-attach sweep: force-detach leftover attachments from OUR failed installs.
 *
 * 2026-11-20 field case: each install attempt whose post-quit helper died
 * mid-flight leaked its mounted DMG. Attachments accumulated as
 * "/Volumes/NextWork 1.1.3-arm64", "... 1", "... 2" (macOS appends suffixes
 * when the base volume name is taken) while the DMG files themselves had been
 * deleted — zombie mounts nobody owned. The existing cleanupStaleAttachment
 * only runs after an attach failure and only matches the current DMG path, so
 * it cannot see these.
 *
 * Ownership test is deliberately conservative — an image is ours when its
 * image-path lives under our updates cache dir, OR its mount point volume name
 * starts with our app name followed by a space (macOS derives the volume name
 * from the DMG; suffixed duplicates like "NextWork 1.1.3-arm64 2" still match
 * the prefix). Anything else (user's own DMGs, installer images) is never
 * touched.
 */
async function sweepLeftoverUpdateAttachments(): Promise<void> {
  let infoJson: string;
  try {
    const infoXml = await execAsync('hdiutil info -plist', HDIUTIL_ATTACH_TIMEOUT_MS);
    infoJson = await plistToJson(infoXml);
  } catch (error) {
    console.warn('[AppUpdate] pre-attach sweep: failed to inspect attached images:', error);
    return;
  }

  const updatesDir = path.join(app.getPath('userData'), 'updates') + path.sep;
  const volumePrefix = `${APP_NAME} `;
  let swept = 0;

  for (const { imagePath, devEntries, mountPoint } of parseHdiutilInfoImages(infoJson)) {
    const isOurs =
      (imagePath + path.sep).startsWith(updatesDir) ||
      (mountPoint !== null && path.basename(mountPoint).startsWith(volumePrefix));
    if (!isOurs) {
      continue;
    }
    console.warn(
      `[AppUpdate] pre-attach sweep: detaching leftover update attachment image=${imagePath} mount=${mountPoint ?? 'none'} (${devEntries.join(', ') || 'no dev entries'})`,
    );
    if (await detachDevEntriesBestEffort(devEntries)) {
      swept += 1;
    }
  }
  if (swept > 0) {
    console.log(`[AppUpdate] pre-attach sweep detached ${swept} leftover attachment(s)`);
  }
}

function plistToJson(xml: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('plutil', ['-convert', 'json', '-o', '-', '-']);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve(stdout);
      } else {
        reject(new Error(
          `${APP_UPDATE_INSTALL_METADATA_READ_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}plutil exit ${code}: ${stderr.trim()}`,
        ));
      }
    });
    // plutil may exit before consuming stdin; without a handler the EPIPE
    // would crash the process instead of rejecting via 'close'.
    child.stdin.on('error', () => {});
    child.stdin.end(xml);
  });
}

interface DmgAttachResult extends HdiutilAttachParseResult {
  rawOutput: string;
}

async function attachDmg(dmgPath: string, explicitMountPoint?: string): Promise<DmgAttachResult> {
  const mountPointArg = explicitMountPoint
    ? ` -mountpoint ${shellEscape(explicitMountPoint)}`
    : '';
  const rawOutput = await execAsync(
    `hdiutil attach ${shellEscape(dmgPath)} -nobrowse -noautoopen -noverify -plist${mountPointArg}`,
    HDIUTIL_ATTACH_TIMEOUT_MS,
  );
  try {
    const json = await plistToJson(rawOutput);
    return { ...parseHdiutilAttachOutput(json), rawOutput };
  } catch (error) {
    console.error('[AppUpdate] failed to convert hdiutil attach output to JSON:', error);
    return { devEntries: [], rawOutput };
  }
}

/** Detaching any device of an image tears down the whole attachment, so stop at the first success. */
async function detachDevEntriesBestEffort(devEntries: string[]): Promise<boolean> {
  for (const dev of devEntries) {
    try {
      await execAsync(`hdiutil detach ${shellEscape(dev)} -force`, HDIUTIL_DETACH_TIMEOUT_MS);
      return true;
    } catch {
      // The device may already be gone; try the next entry.
    }
  }
  return false;
}

/**
 * Detach a leftover attachment of this DMG. A stale attachment makes every
 * subsequent `hdiutil attach` return the attached-but-unmounted device table
 * in ~100ms, so retries would fail forever without this cleanup.
 */
async function cleanupStaleAttachment(dmgPath: string, knownDevEntries: string[]): Promise<void> {
  let devEntries = knownDevEntries;
  if (!devEntries.length) {
    try {
      const infoXml = await execAsync('hdiutil info -plist', HDIUTIL_ATTACH_TIMEOUT_MS);
      devEntries = findAttachedDevEntries(await plistToJson(infoXml), dmgPath);
    } catch (error) {
      console.warn('[AppUpdate] failed to inspect attached images:', error);
    }
  }
  if (!devEntries.length) {
    console.warn('[AppUpdate] no attached devices found for the DMG, nothing to detach');
    return;
  }
  if (await detachDevEntriesBestEffort(devEntries)) {
    console.log(`[AppUpdate] detached stale image attachment (${devEntries.join(', ')})`);
  } else {
    console.warn(`[AppUpdate] failed to detach stale image attachment (${devEntries.join(', ')})`);
  }
}

/**
 * Hand the DMG to Finder as a last resort. When mounting is blocked
 * system-wide (security tooling, broken /Volumes permissions), Finder
 * surfaces the real system error to the user, which the hidden hdiutil path
 * never can.
 */
async function openDmgForManualInstall(dmgPath: string): Promise<void> {
  try {
    const openError = await shell.openPath(dmgPath);
    if (openError) {
      console.warn(`[AppUpdate] failed to open DMG in Finder: ${openError}`);
      shell.showItemInFolder(dmgPath);
    }
  } catch (error) {
    console.warn('[AppUpdate] failed to reveal DMG for manual install:', error);
  }
}

/**
 * Clear Dock's cached icon bitmap for the app bundle and restart the Dock.
 *
 * macOS caches every app's icon bitmap into Dock's own file:
 * DARWIN_USER_CACHE_DIR/com.apple.dock.iconcache. DARWIN_USER_CACHE_DIR is the
 * "C" directory next to "T" (app.getPath('temp')) under
 * /private/var/folders/<xx>/<yyy>/, so deriving the sibling is enough.
 *
 * Why this is mandatory after replacing a bundle: the cache still holds the old
 * bitmap, and Dock renders the app as a blank white placeholder while Finder
 * and NSWorkspace resolve the icon fine — the field symptom looks exactly like
 * "the build lost its icon" and wastes hours in icns/Info.plist/LaunchServices
 * debugging. `killall Dock` alone does NOT help: the cache file is not rebuilt
 * when the Dock process exits, it must be deleted first. 2026-10-14 field case
 * (white Dock icon after an update) was exactly this.
 *
 * Formerly embedded in the retired post-quit helper script; moved here when
 * the macOS install switched to in-process swap.
 */
async function clearDockIconCacheAndRestartDock(): Promise<void> {
  const darwinUserCacheDir = path.join(path.dirname(app.getPath('temp')), 'C');
  const dockIconCachePath = path.join(darwinUserCacheDir, 'com.apple.dock.iconcache');
  console.log(`[AppUpdate] clearing Dock icon cache: ${dockIconCachePath}`);
  try {
    await fs.promises.rm(dockIconCachePath, { force: true });
  } catch (error) {
    console.warn('[AppUpdate] failed to remove Dock icon cache (best effort):', error);
  }
  try {
    await execAsync('killall Dock', 10_000);
  } catch (error) {
    console.warn('[AppUpdate] failed to restart Dock (best effort):', error);
  }
}

async function removeMountDirBestEffort(dir: string | null): Promise<void> {
  if (!dir) {
    return;
  }
  // rmdir, not rm -rf: if the volume is still mounted here the directory is
  // busy/non-empty and removal fails, which is the safe outcome.
  await fs.promises.rmdir(dir).catch(() => {});
}

/** Timeout for each copy/move step of the swap install (ms). */
const APP_SWAP_STEP_TIMEOUT_MS = 300_000;

/** Name fragments of the hidden swap directories placed next to the target app. */
export const MAC_SWAP_STAGING_INFIX = '.staging-';
export const MAC_SWAP_BACKUP_INFIX = '.backup-';

/**
 * Exit code the privileged swap command uses to signal "swap failed but the
 * previous version was restored". osascript does not propagate the inner exit
 * code as its own (it exits 1 with a localized message), so callers recognize
 * it from the trailing `(90)` AppleScript error number in stderr.
 */
export const MAC_SWAP_ROLLED_BACK_EXIT_CODE = 90;

export interface MacSwapPaths {
  staging: string;
  backup: string;
}

/**
 * Staging and backup live next to the target app: rename(2) is only atomic
 * within one filesystem, and sharing the parent directory is the reliable way
 * to stay on the target's volume (the app may live outside /Applications).
 * The leading dot hides them in Finder, and the names do not end in ".app" so
 * LaunchServices ignores them.
 */
export function buildMacSwapPaths(targetApp: string, timestamp: number): MacSwapPaths {
  const dir = path.dirname(targetApp);
  const base = path.basename(targetApp);
  return {
    staging: path.join(dir, `.${base}${MAC_SWAP_STAGING_INFIX}${timestamp}`),
    backup: path.join(dir, `.${base}${MAC_SWAP_BACKUP_INFIX}${timestamp}`),
  };
}

/**
 * Composite sequence for the privileged path, which must be a single shell
 * command: every `do shell script … with administrator privileges` call shows
 * its own password prompt. Rollback is embedded — a failed swap-in restores
 * the backup and exits with MAC_SWAP_ROLLED_BACK_EXIT_CODE. The `[ ! -e … ]`
 * guards cover a missing target app (fresh install fallback).
 */
export function buildMacSwapInstallCommand(
  sourceApp: string,
  targetApp: string,
  swapPaths: MacSwapPaths,
): string {
  const src = shellEscape(sourceApp);
  const tgt = shellEscape(targetApp);
  const stg = shellEscape(swapPaths.staging);
  const bak = shellEscape(swapPaths.backup);
  return (
    `cp -R ${src} ${stg}` +
    ` && { [ ! -e ${tgt} ] || mv ${tgt} ${bak}; }` +
    ` && { mv ${stg} ${tgt} || { [ ! -e ${bak} ] || mv ${bak} ${tgt}; exit ${MAC_SWAP_ROLLED_BACK_EXIT_CODE}; }; }` +
    ` && { [ ! -e ${bak} ] || rm -rf ${bak}; }`
  );
}

function execFileAsync(file: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 10 * 1024 * 1024, timeout: timeoutMs }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`${APP_UPDATE_INSTALL_CMD_FAILED_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${error.message}\n${stderr}`));
      } else {
        resolve(stdout.trim());
      }
    });
  });
}

/**
 * Escape for an AppleScript string literal. `$` and backtick must NOT be
 * escaped here: the swap command wraps paths in single quotes, and AppleScript
 * passes unknown escapes like `\$` through with the backslash intact, which
 * would corrupt the path inside those quotes.
 */
const escapeForAppleScriptString = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

async function runPrivilegedSwapInstall(sourceApp: string, targetApp: string): Promise<void> {
  // Fresh timestamp: `cp -R` into an existing directory copies the source
  // inside it, so staging names are never reused across attempts.
  const swapPaths = buildMacSwapPaths(targetApp, Date.now());
  const command = buildMacSwapInstallCommand(sourceApp, targetApp, swapPaths);
  // argv array (no outer shell): the command contains single quotes from
  // shellEscape, which an `osascript -e '…'` shell wrapper could not carry.
  await execFileAsync(
    'osascript',
    ['-e', `do shell script "${escapeForAppleScriptString(command)}" with administrator privileges`],
    APP_SWAP_STEP_TIMEOUT_MS,
  );
}

/** Whether a failed privileged swap reported "previous version restored". */
function isPrivilegedSwapRolledBack(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(`(${MAC_SWAP_ROLLED_BACK_EXIT_CODE})`);
}

type SwapFailureOutcome = 'untouched' | 'rolled-back' | 'backup-stranded';

class SwapInstallError extends Error {
  readonly outcome: SwapFailureOutcome;
  readonly backupPath?: string;

  constructor(message: string, outcome: SwapFailureOutcome, backupPath?: string) {
    super(message);
    this.outcome = outcome;
    this.backupPath = backupPath;
  }
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.promises.lstat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function removeDirBestEffort(dir: string): Promise<void> {
  try {
    await fs.promises.rm(dir, { recursive: true, force: true });
  } catch (error) {
    console.warn(`[AppUpdate] failed to remove ${dir}:`, error);
  }
}

/**
 * Remove leftover staging/backup directories from earlier attempts. `cp -R`
 * into an existing staging directory would nest the copy inside it, and
 * leftovers would otherwise accumulate forever. Best effort: a root-owned
 * leftover from a failed privileged attempt may survive, which is harmless
 * (hidden directory, disk space only).
 */
async function cleanupSwapLeftovers(targetApp: string): Promise<void> {
  const targetDir = path.dirname(targetApp);
  const base = path.basename(targetApp);
  const prefixes = [`.${base}${MAC_SWAP_STAGING_INFIX}`, `.${base}${MAC_SWAP_BACKUP_INFIX}`];
  let entries: string[];
  try {
    entries = await fs.promises.readdir(targetDir);
  } catch (error) {
    console.warn('[AppUpdate] failed to scan for swap leftovers:', error);
    return;
  }
  for (const entry of entries) {
    if (!prefixes.some((prefix) => entry.startsWith(prefix))) {
      continue;
    }
    const leftover = path.join(targetDir, entry);
    console.log(`[AppUpdate] removing swap leftover: ${leftover}`);
    await removeDirBestEffort(leftover);
  }
}

/**
 * Stage-copy the new app next to the target, then swap it in with atomic
 * renames, keeping a backup of the current install until the new one is in
 * place. The copy — the step most likely to fail (300+ MB, disk space) — runs
 * before the current install is touched; the previous `rm -rf && cp -R`
 * sequence deleted the user's app before the copy had succeeded.
 */
async function swapInstallWithUserPerms(sourceApp: string, targetApp: string): Promise<void> {
  const { staging, backup } = buildMacSwapPaths(targetApp, Date.now());

  console.log(`[AppUpdate] Copying app bundle to staging: ${staging}`);
  try {
    await execAsync(
      `cp -R ${shellEscape(sourceApp)} ${shellEscape(staging)}`,
      APP_SWAP_STEP_TIMEOUT_MS,
    );
  } catch (error) {
    await removeDirBestEffort(staging);
    throw new SwapInstallError(
      `staging copy failed: ${error instanceof Error ? error.message : String(error)}`,
      'untouched',
    );
  }

  let backupCreated = false;
  if (await pathExists(targetApp)) {
    console.log(`[AppUpdate] Moving current app to backup: ${backup}`);
    try {
      await execAsync(`mv ${shellEscape(targetApp)} ${shellEscape(backup)}`, APP_SWAP_STEP_TIMEOUT_MS);
      backupCreated = true;
    } catch (error) {
      await removeDirBestEffort(staging);
      throw new SwapInstallError(
        `backup move failed: ${error instanceof Error ? error.message : String(error)}`,
        'untouched',
      );
    }
  }

  console.log('[AppUpdate] Swapping staged app into place...');
  try {
    await execAsync(`mv ${shellEscape(staging)} ${shellEscape(targetApp)}`, APP_SWAP_STEP_TIMEOUT_MS);
  } catch (error) {
    const swapMessage = error instanceof Error ? error.message : String(error);
    if (backupCreated) {
      try {
        await execAsync(`mv ${shellEscape(backup)} ${shellEscape(targetApp)}`, APP_SWAP_STEP_TIMEOUT_MS);
        console.warn('[AppUpdate] swap-in failed, previous version restored');
      } catch (rollbackError) {
        console.error(
          `[AppUpdate] rollback failed, previous version preserved at: ${backup}`,
          rollbackError,
        );
        await removeDirBestEffort(staging);
        throw new SwapInstallError(
          `swap-in failed and rollback failed: ${swapMessage}`,
          'backup-stranded',
          backup,
        );
      }
    }
    await removeDirBestEffort(staging);
    throw new SwapInstallError(
      `swap-in failed: ${swapMessage}`,
      backupCreated ? 'rolled-back' : 'untouched',
    );
  }

  if (backupCreated) {
    // The new version is already in place; a surviving backup is swept by the
    // next install's leftover cleanup.
    await removeDirBestEffort(backup);
  }
}

export async function swapInstallMacApp(sourceApp: string, targetApp: string): Promise<void> {
  await cleanupSwapLeftovers(targetApp);

  let normalOutcome: SwapFailureOutcome = 'untouched';
  try {
    await swapInstallWithUserPerms(sourceApp, targetApp);
    console.log('[AppUpdate] Swap install succeeded');
    return;
  } catch (error) {
    const swapError = error instanceof SwapInstallError ? error : null;
    if (swapError?.outcome === 'backup-stranded') {
      // The filesystem is in an unexpected state (target gone, old version
      // stranded in the backup dir); retrying with privileges could make it
      // worse, so surface the recovery path instead.
      throw new Error(
        `${APP_UPDATE_INSTALL_SWAP_STRANDED_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${swapError.backupPath}`,
      );
    }
    normalOutcome = swapError?.outcome ?? 'untouched';
    console.warn(
      `[AppUpdate] normal swap install failed (${normalOutcome}), requesting admin privileges:`,
      error,
    );
}

  try {
    await runPrivilegedSwapInstall(sourceApp, targetApp);
    console.log('[AppUpdate] Admin swap install succeeded');
  } catch (adminError) {
    const rolledBack = isPrivilegedSwapRolledBack(adminError) || normalOutcome === 'rolled-back';
    const adminDetail = `${adminError instanceof Error ? adminError.message : ''} (${rolledBack ? 'rolled-back' : 'untouched'})`;
    throw new Error(
      `${APP_UPDATE_INSTALL_PERMS_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${adminDetail}`,
    );
  }
}

async function installMacDmg(dmgPath: string, expectedVersion?: string): Promise<void> {
  let mountPoint: string | null = null;
  let attachedDevEntries: string[] = [];
  let explicitMountDir: string | null = null;

  try {
    console.log('[AppUpdate] Mounting DMG...');
    // 挂载前先清掉自家残留（2026-11-20 事故：六次失败留下三个 zombie 挂载
    // /Volumes/NextWork 1.1.3-arm64{, 1, 2}，而 dmg 文件早已被删）。不预清
    // 的话新挂载会被 macOS 命名成「... 2」继续漂移，且 attach 返回空 mount
    // 走不到 cleanupStaleAttachment（那个只在 attach 失败后才跑、且只认当前
    // dmg 路径）。见 sweepLeftoverUpdateAttachments。
    await sweepLeftoverUpdateAttachments();
    let attach = await attachDmg(dmgPath);
    attachedDevEntries = attach.devEntries;

    if (!attach.mountPoint) {
      // Attached but the volume never mounted (hdiutil still exits 0): either
      // DiskArbitration is blocked on this machine or a previous failed
      // install left a stale attachment. Clean up and retry once with an
      // explicit mount point outside /Volumes.
      console.error(
        `[AppUpdate] hdiutil attach returned no mount point (devices: ${attachedDevEntries.join(', ') || 'none'}), raw output:\n${attach.rawOutput}`,
      );
      await cleanupStaleAttachment(dmgPath, attachedDevEntries);
      attachedDevEntries = [];

      explicitMountDir = path.join(
        app.getPath('userData'),
        'updates',
        `${MAC_UPDATE_MOUNT_DIR_PREFIX}${Date.now()}`,
      );
      await fs.promises.mkdir(explicitMountDir, { recursive: true });
      console.log(`[AppUpdate] Retrying attach with explicit mount point: ${explicitMountDir}`);
      attach = await attachDmg(dmgPath, explicitMountDir);
      attachedDevEntries = attach.devEntries;

      if (!attach.mountPoint) {
        console.error(
          `[AppUpdate] retry attach still returned no mount point, raw output:\n${attach.rawOutput}`,
        );
        await openDmgForManualInstall(dmgPath);
        throw new Error(APP_UPDATE_INSTALL_MOUNT_FAILED_ERROR);
      }
    }

    mountPoint = attach.mountPoint;
    console.log(`[AppUpdate] Mounted at: ${mountPoint}`);

    // Find .app bundle in mount point
    const entries = await fs.promises.readdir(mountPoint);
    const appBundle = entries.find((e) => e.endsWith('.app'));
    if (!appBundle) {
      throw new Error(APP_UPDATE_INSTALL_NO_APP_BUNDLE_ERROR);
    }

    const sourceApp = path.join(mountPoint, appBundle);
    console.log(`[AppUpdate] Source app: ${sourceApp}`);

    const metadata = await readMacBundleMetadata(sourceApp);
    console.log(
      `[AppUpdate] Mounted app metadata: bundleId=${metadata.bundleId || 'unknown'}, executable=${metadata.executable || 'unknown'}, version=${metadata.version || 'unknown'}`,
    );
    console.log(
      `[AppUpdate] Expected macOS metadata: bundleId=${APP_USER_MODEL_ID}, version=${expectedVersion ?? 'any'}, arch=${getExpectedMacArch()}`,
    );
    validateMacBundleMetadata(metadata, expectedVersion);

    const architectures = await readMacExecutableArchitectures(sourceApp, metadata.executable);
    const expectedArch = getExpectedMacArch();
    console.log(`[AppUpdate] Mounted app executable architectures: ${architectures.join(', ') || 'unknown'}`);
    if (!architectures.includes(expectedArch)) {
      throw new Error(
        `${APP_UPDATE_INSTALL_ARCH_MISMATCH_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${expectedArch}/${architectures.join(', ') || 'unknown'}`,
      );
    }

    const { currentAppPath, targetApp } = await resolveMacInstallPaths(appBundle);
    console.log(`[AppUpdate] Current app: ${currentAppPath ?? 'N/A'}`);
    console.log(`[AppUpdate] Target app: ${targetApp}`);

    // 2026-11-20 线上案例（线上 1.1.2 → 1.1.3，Mac 客户机 6/6 失败）：此前这里
    // 走 scheduleMacPostQuitInstall —— 退出应用后靠 detached 孤儿脚本换包。
    // 那台机器上孤儿 helper 在 spawn 后 ~2 秒内被外部 SIGKILL（helper 日志止步
    // 于 "clearing leftover processes"，换包命令从未执行，系统日志无击杀者痕迹），
    // 于是应用回 1.1.2 → 判 ineffective → 重下 613MB → 再失败，无限循环且挂载
    // 点泄漏。孤儿进程在这类环境下活不到换包，唯一可靠路径是应用还活着时自己
    // 完成 swap：staging 拷贝 → 原子 mv 换入 → 失败自动回滚（上游 LobsterAI
    // 2026.9.4 生产同款方案）。swapInstallMacApp 一直在本文件里，只是没人接线。
    // 运行中换包的风险账：staging 拷贝完成前旧 bundle 绝不动；换入是同目录原子
    // rename；换完立刻 relaunch + quit，旧进程读半换资源的时间窗趋近于零。
    await swapInstallMacApp(sourceApp, targetApp);
    console.log('[AppUpdate] macOS swap install finished, cleaning up mounted DMG');

    // In-process 收尾（原来这些归 helper 管）：卸挂载、删 dmg、清 Dock 图标
    // 缓存，然后 relaunch 到新 bundle 再退出。任何一步失败都不影响安装结果，
    // 只影响整洁度 —— 全部 best-effort。
    try {
      await execAsync(`hdiutil detach ${shellEscape(mountPoint)} -force`, HDIUTIL_DETACH_TIMEOUT_MS);
    } catch (error) {
      console.warn('[AppUpdate] failed to detach DMG after swap install (best effort):', error);
    }
    mountPoint = null;
    attachedDevEntries = [];
    await removeMountDirBestEffort(explicitMountDir);
    explicitMountDir = null;

    try {
      await fs.promises.unlink(dmgPath);
    } catch (error) {
      console.warn(`[AppUpdate] failed to remove downloaded DMG (best effort): ${dmgPath}`, error);
    }

    await clearDockIconCacheAndRestartDock();

    // Relaunch 必须指向新 bundle 的可执行文件：app.relaunch() 默认复用
    // process.execPath，而旧 bundle 已被 swap 成新版本，默认路径恰好也是新的；
    // 但显式指定可以在 executable 名变化时仍然正确。
    const newExecutable = metadata.executable || app.getName();
    const newExecutablePath = path.join(targetApp, 'Contents', 'MacOS', newExecutable);
    try {
      await fs.promises.access(newExecutablePath, fs.constants.X_OK);
      console.log(`[AppUpdate] Relaunching new executable: ${newExecutablePath}`);
      app.relaunch({ execPath: newExecutablePath });
    } catch (error) {
      console.warn('[AppUpdate] new executable not accessible, relaunching via default:', error);
      app.relaunch();
    }

    // Swap 完成后旧 bundle 已不在，新 bundle 就位；退出前所有清理已做完，
    // quit 不会再有「资源来自半换 bundle」的问题。
    quitAppWithoutConfirmation('macOS update install');
  } catch (error) {
    console.error('[AppUpdate] macOS install error:', error);
    // Never leave the image attached on failure: a stale attachment poisons
    // every retry (attach returns instantly with no mount point).
    if (mountPoint) {
      try {
        await execAsync(`hdiutil detach ${shellEscape(mountPoint)} -force`, HDIUTIL_DETACH_TIMEOUT_MS);
        attachedDevEntries = [];
      } catch {
        // Fall back to detaching by device entry below.
      }
    }
    if (attachedDevEntries.length) {
      await detachDevEntriesBestEffort(attachedDevEntries);
    }
    await removeMountDirBestEffort(explicitMountDir);
    // 安装失败时把 dmg 交给 Finder：用户至少有一条手动安装的出路，而不是
    // 「应用退出又回来，什么都没发生」（2026-11-20 案例里用户被困在循环里
    // 只能靠同事手工换包解围）。
    if (process.platform === 'darwin') {
      await openDmgForManualInstall(dmgPath);
    }
    throw error;
  }
}

/**
 * NSIS upgrade arguments understood by the (patched) electron-builder
 * assisted installer. `--updated` puts it in update mode: every interactive
 * page (install mode, directory, finish) is skipped, the previous install
 * directory is reused from the registry, and the Cancel button is disabled —
 * the only visible UI is the install-files page with its real progress bar.
 * `--force-run` relaunches the app once files are in place (via
 * ExecShellAsUser, so the new instance is not elevated); the relaunched app
 * receives `--updated` as an argv flag. Deliberately NOT `/S`: silent mode
 * would hide the progress bar for the minutes-long extraction.
 */
export const WINDOWS_UPDATE_INSTALL_ARGS = ['--force-run', '--updated'] as const;

/** Installer switch that forbids adding Windows Defender exclusions. */
export const WINDOWS_NO_DEFENDER_EXCLUSION_ARG = '/NoDefenderExclusion';

/** Win32 ERROR_CANCELLED: the user declined the UAC elevation prompt. */
export const WINDOWS_UAC_DECLINED_EXIT_CODE = 1223;

/**
 * How long the hidden launcher may sit on the UAC prompt. The secure-desktop
 * consent dialog auto-cancels itself after ~2 minutes; 5 minutes leaves margin
 * so a slow decision is never mistaken for a hang.
 */
const WINDOWS_INSTALLER_LAUNCH_TIMEOUT_MS = 300_000;
const WINDOWS_INSTALLER_PATH_ENV = 'NEXTWORK_UPDATE_INSTALLER_PATH';
const WINDOWS_INSTALLER_WORKDIR_ENV = 'NEXTWORK_UPDATE_INSTALLER_WORKDIR';

export interface WindowsPowerShellCandidateOptions {
  systemRoot: string;
  processArch: typeof process.arch;
  env: NodeJS.ProcessEnv;
}

/**
 * Build trusted PowerShell candidates without consulting PATH. Sysnative is
 * the only way for a 32-bit process on 64-bit Windows to bypass WOW64
 * redirection and reach the native System32 directory.
 */
export function buildWindowsPowerShellCandidatePaths(
  options: WindowsPowerShellCandidateOptions,
): string[] {
  const normalizedRoot = path.win32.normalize(options.systemRoot.trim())
    .replace(/[\\/]+$/, '');
  if (!/^[a-zA-Z]:\\Windows$/i.test(normalizedRoot)) {
    return [];
  }

  const nativeArchitecture =
    options.env.PROCESSOR_ARCHITEW6432
    ?? options.env.processor_architew6432
    ?? '';
  const isWow64 =
    options.processArch === 'ia32'
    && /^(amd64|arm64|ia64)$/i.test(nativeArchitecture);
  const relativePowerShellPath = path.win32.join(
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const candidates: string[] = [];

  if (isWow64) {
    candidates.push(path.win32.join(
      normalizedRoot,
      'Sysnative',
      relativePowerShellPath,
    ));
  }
  candidates.push(path.win32.join(
    normalizedRoot,
    'System32',
    relativePowerShellPath,
  ));

  return candidates;
}

export interface ResolveWindowsPowerShellPathOptions {
  systemRoot?: string;
  processArch?: typeof process.arch;
  env?: NodeJS.ProcessEnv;
  isTrustedFile?: (candidatePath: string) => boolean;
}

function isTrustedWindowsSystemFile(candidatePath: string): boolean {
  try {
    const stat = fs.lstatSync(candidatePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Resolve an existing system PowerShell executable without PATH lookup. */
export function resolveWindowsPowerShellPath(
  options: ResolveWindowsPowerShellPathOptions = {},
): string | null {
  const env = options.env ?? process.env;
  const systemRoot =
    options.systemRoot
    ?? env.SystemRoot
    ?? env.SYSTEMROOT
    ?? env.windir
    ?? env.WINDIR
    ?? 'C:\\Windows';
  const candidates = buildWindowsPowerShellCandidatePaths({
    systemRoot,
    processArch: options.processArch ?? process.arch,
    env,
  });
  const isTrustedFile = options.isTrustedFile ?? isTrustedWindowsSystemFile;
  return candidates.find(candidate => isTrustedFile(candidate)) ?? null;
}

/**
 * The installer's manifest requests administrator (customHeader in
 * scripts/nsis-installer.nsh), so CreateProcess-based spawns fail with
 * ERROR_ELEVATION_REQUIRED instead of showing the UAC prompt; only
 * ShellExecute semantics can elevate, and shell.openPath cannot pass the
 * update-mode arguments. PowerShell's Start-Process goes through
 * ShellExecute and reports a declined prompt as Win32Exception 1223, which
 * this script turns into a distinct exit code — the exception *message* is
 * localized by the OS, so the native error code is the only stable signal.
 *
 * The working directory is forced outside the install tree because the child
 * inherits it and keeps it for its whole lifetime: NSIS rename-operates the old
 * install directory away before laying down the new one, and Windows refuses
 * that rename with ERROR_SHARING_VIOLATION (32) while *any* process still has
 * the directory as its CWD. Launching from a desktop shortcut makes the app's
 * CWD the install directory, and both this PowerShell and the installer it
 * starts would inherit it — so the upgrade could never get past the rename.
 * `$workdir` has to be non-empty or Start-Process refuses the parameter, and
 * the app's own directory is exactly what must be avoided, so `$env:TEMP` is
 * the fallback.
 */
export function buildWindowsInstallerLaunchScript(
  extraArgs: readonly string[] = [],
): string {
  const argumentList = [...WINDOWS_UPDATE_INSTALL_ARGS, ...extraArgs]
    .map(arg => `'${arg}'`)
    .join(',');
  return (
    `$ErrorActionPreference = 'Stop'; ` +
    `$installer = $env:${WINDOWS_INSTALLER_PATH_ENV}; ` +
    `if ([string]::IsNullOrWhiteSpace($installer)) { ` +
    `[Console]::Error.WriteLine('Installer path is missing'); exit 1 }; ` +
    `$workdir = $env:${WINDOWS_INSTALLER_WORKDIR_ENV}; ` +
    `if ([string]::IsNullOrWhiteSpace($workdir)) { $workdir = $env:TEMP }; ` +
    // SystemRoot is the last resort: Start-Process rejects an empty
    // -WorkingDirectory outright (a parameter-binding error, not a launch
    // failure), so an empty value here would turn a working update into the
    // no-argument wizard fallback. C:\Windows is never the install directory.
    `if ([string]::IsNullOrWhiteSpace($workdir)) { $workdir = $env:SystemRoot }; ` +
    `try { Start-Process -FilePath $installer -WorkingDirectory $workdir -ArgumentList ${argumentList} } ` +
    `catch { ` +
    `$native = $_.Exception.NativeErrorCode; ` +
    `if ($null -eq $native -and $_.Exception.InnerException) { $native = $_.Exception.InnerException.NativeErrorCode }; ` +
    `[Console]::Error.WriteLine($_.Exception.Message); ` +
    `if ($native -eq ${WINDOWS_UAC_DECLINED_EXIT_CODE}) { exit ${WINDOWS_UAC_DECLINED_EXIT_CODE} }; ` +
    `exit 1 }`
  );
}

/**
 * A directory the installer launcher can safely sit in.
 *
 * The app is normally started from a desktop shortcut, which makes the install
 * directory its CWD; every process started without an explicit directory
 * inherits it, and Windows blocks renaming a directory that any live process
 * has as its CWD. The temp directory is always outside the install tree, and
 * the drive root covers the (vanishingly unlikely) case where the temp path
 * cannot be resolved at all — it can never be the install directory, because
 * NSIS never installs into a bare drive root.
 */
function resolveInstallerWorkingDirectory(): string {
  try {
    const temp = app.getPath('temp');
    if (temp && path.isAbsolute(temp)) return temp;
  } catch {
    // `app` is unavailable outside the Electron main process.
  }
  return path.parse(process.execPath).root || 'C:\\';
}

/**
 * Run `task` with the main process parked in `directory`.
 *
 * `shell.openPath` cannot pass a working directory to ShellExecute, so the
 * process's own CWD is the only lever — and that CWD is the install directory
 * whenever the app was started from its shortcut, which is exactly what the
 * installer must not inherit. Restored afterwards because `process.chdir` is
 * process-wide: on the error path this app keeps running and has to stay a
 * normal citizen, and a retry re-parks it anyway.
 */
async function withProcessWorkingDirectory<T>(
  directory: string,
  task: () => Promise<T>,
): Promise<T> {
  let previous: string | null = null;
  try {
    previous = process.cwd();
    process.chdir(directory);
  } catch {
    previous = null;
  }
  try {
    return await task();
  } finally {
    if (previous !== null) {
      try {
        process.chdir(previous);
      } catch {
        // The previous directory may have been renamed away by the install.
      }
    }
  }
}

function execFileWithExitCode(
  file: string,
  args: string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
  cwd?: string,
): Promise<{ code: number; stderr: string }> {
  return new Promise(resolve => {
    execFile(
      file,
      args,
      {
        maxBuffer: 10 * 1024 * 1024,
        timeout: timeoutMs,
        windowsHide: true,
        env,
        cwd,
      },
      (error, _stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, stderr });
          return;
        }
        // Non-numeric codes (spawn failures like ENOENT, timeout kills) all
        // collapse into the generic-failure code 1.
        const rawCode = (error as { code?: unknown }).code;
        resolve({
          code: typeof rawCode === 'number' ? rawCode : 1,
          stderr: stderr || error.message,
        });
      },
    );
  });
}

async function installWindowsNsis(
  exePath: string,
  options?: InstallUpdateOptions,
): Promise<void> {
  // Launch the installer while the app still owns the foreground so the UAC
  // elevation prompt (the installer requests admin) appears in front of the
  // user. The install runs in update mode: no questions asked, existing
  // install directory, a progress-bar-only window for the minutes-long
  // extraction, then an automatic relaunch.
  //
  // The app quits only after the elevated process actually started: a declined
  // prompt keeps this instance running so the coordinator returns to Ready and
  // offers a retry instead of quitting into nothing.
  //
  // Quitting in parallel with the installer running is safe: the NSIS
  // customCheckAppRunning macro stops remaining NextWork processes by image
  // name and polls until they are gone before replacing files. The installer
  // process itself is named nextwork-update-*, so it is not affected by that
  // kill.
  console.log(`[AppUpdate] Launching Windows installer in update mode: ${exePath}`);
  const extraArgs = options?.noDefenderExclusion === true
    ? [WINDOWS_NO_DEFENDER_EXCLUSION_ARG]
    : [];
  // Nothing that outlives this call may sit in the install directory: the app
  // was started from a desktop shortcut, so its CWD is the install directory,
  // and the installer has to rename that directory away. Both the launcher and
  // the installer it spawns are pointed at the temp directory instead.
  const workDir = resolveInstallerWorkingDirectory();
  const powerShellPath = resolveWindowsPowerShellPath();
  if (powerShellPath) {
    console.log(`[AppUpdate] Using trusted Windows PowerShell: ${powerShellPath}`);
  } else {
    console.warn('[AppUpdate] Trusted Windows PowerShell unavailable; using wizard fallback');
  }
  const launch = powerShellPath
    ? await execFileWithExitCode(
        powerShellPath,
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          buildWindowsInstallerLaunchScript(extraArgs),
        ],
        WINDOWS_INSTALLER_LAUNCH_TIMEOUT_MS,
        {
          ...process.env,
          [WINDOWS_INSTALLER_PATH_ENV]: exePath,
          [WINDOWS_INSTALLER_WORKDIR_ENV]: workDir,
        },
        workDir,
      )
    : {
        code: 1,
        stderr: 'Trusted Windows PowerShell executable was not found',
      };

  if (launch.code === 0) {
    console.log(
      `[AppUpdate] Installer launched, invocation_source=app-update launcher_fallback=${WindowsInstallerLauncherFallback.None} updated_flag=true ui_mode=interactive`,
    );
    quitAppWithoutConfirmation('Windows update install');
    return;
  }

  if (launch.code === WINDOWS_UAC_DECLINED_EXIT_CODE) {
    // The user said no. Do not relaunch the installer through the fallback —
    // it would immediately raise a second elevation prompt.
    console.warn('[AppUpdate] update install declined at the UAC prompt');
    throw new Error(APP_UPDATE_ELEVATION_DECLINED_ERROR);
  }

  // PowerShell unavailable or blocked (policy, security software): fall back
  // to the plain full wizard so the user still has an update path. Known
  // trade-off: shell.openPath cannot carry arguments, so this path ignores
  // noDefenderExclusion — acceptable for the rare triple overlap of
  // enterprise opt-out + broken PowerShell + wizard fallback.
  console.error(
    `[AppUpdate] update-mode installer launch failed (code=${launch.code}): ${launch.stderr.trim()}`,
  );
  console.warn(
    `[AppUpdate] Installer launcher fallback, invocation_source=app-update launcher_fallback=${WindowsInstallerLauncherFallback.WizardNoArgs} updated_flag=false ui_mode=interactive`,
  );
  const launchError = await withProcessWorkingDirectory(
    workDir,
    () => shell.openPath(exePath),
  );
  if (launchError) {
    console.error(`[AppUpdate] failed to launch installer: ${launchError}`);
    // Leave the user a manual path instead of failing silently: reveal the
    // downloaded installer in Explorer so they can double-click it.
    shell.showItemInFolder(exePath);
    throw new Error(`${APP_UPDATE_INSTALL_LAUNCH_FAILED_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${launchError}`);
  }

  console.log('[AppUpdate] Installer launched interactively, quitting app');
  quitAppWithoutConfirmation('Windows update installer wizard');
}
