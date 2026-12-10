import crypto from 'crypto';
import { app, BrowserWindow, session, shell } from 'electron';
import fs from 'fs';
import path from 'path';

import {
  APP_UPDATE_CHECK_CODE_ERROR,
  APP_UPDATE_CHECK_FAILED_ERROR,
  APP_UPDATE_CHECK_HTTP_ERROR,
  APP_UPDATE_DOWNLOAD_CANCELLED_ERROR,
  APP_UPDATE_DOWNLOAD_FAILED_ERROR,
  APP_UPDATE_DOWNLOAD_FILE_ERROR,
  APP_UPDATE_FILE_INVALID_ERROR,
  APP_UPDATE_INSTALL_ATTEMPT_LIMIT,
  APP_UPDATE_INSTALL_FAILED_ERROR,
  APP_UPDATE_INSTALL_FILE_ERROR,
  APP_UPDATE_INSTALL_NO_EFFECT_ERROR,
  APP_UPDATE_INSTALL_NOT_READY_ERROR,
  APP_UPDATE_MARKER_DETAIL_SEPARATOR,
  APP_UPDATE_URL_UNTRUSTED_ERROR,
  type AppUpdateCheckResult,
  type AppUpdateInfo,
  AppUpdateIpc,
  type AppUpdateRuntimeState,
  AppUpdateSource,
  AppUpdateStatus,
  isManualDownloadUrl,
} from '../../shared/appUpdate/constants';
import { APP_PROFILE } from '../appConstants';
import type { SqliteStore } from '../sqliteStore';
import {
  cancelActiveDownload,
  downloadUpdate,
  installUpdate,
  MAC_UPDATE_MOUNT_DIR_PREFIX,
} from './appUpdateInstaller';
import {
  AppUpdateUrlUntrustedError,
  assertOwnedWindowsInstallerChannel,
  assertTrustedWindowsInstallerUrl,
  isForeignChannelWindowsInstallerUrl,
  isSecureWindowsInstallerOrigin,
  validateWindowsInstallerUrl,
  WINDOWS_INSTALLER_URL_POLICY_VERSION,
  type WindowsInstallerUrlPolicyReceipt,
} from './appUpdateUrlPolicy';
import {
  getFallbackDownloadUrl,
  getManualUpdateCheckUrl,
  getUpdateCheckUrl,
} from './endpoints';
import { getKeyfromAttribution } from './keyfromAttribution';
import { writeProfileHandoffMarker } from './updateProfilePrefCarryover';

type ChangeLogLang = {
  title?: string;
  content?: string[];
};

type PlatformDownload = {
  url?: string;
};

type UpdateApiResponse = {
  code?: number;
  data?: {
    value?: {
      version?: string;
      date?: string;
      changeLog?: {
        ch?: ChangeLogLang;
        en?: ChangeLogLang;
      };
      macIntel?: PlatformDownload;
      macArm?: PlatformDownload;
      windowsX64?: PlatformDownload;
    };
  };
};

type StoredAuthTokens = {
  accessToken?: string;
};

/**
 * Node.js 文件系统错误都带一个稳定的字符串 code（EACCES / EPERM / ENOSPC /
 * ENOENT / EBUSY …）。code 与系统语言无关，而 message 是英文或本地化的系统
 * 文案，所以跨 IPC 只带 code，由渲染层翻成中文。
 */
function readNodeFsErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(code) ? code : null;
}

/**
 * 把更新流程里的失败归一成渲染层能翻译的消息。只做一件事：把 Node 文件
 * 系统错误折成 `<marker>: <code>`——这类错误的 message 是英文系统文案
 * （如 "EACCES: permission denied, open '…'"），渲染层无从识别，只有与系统
 * 语言无关的 code 能稳定归类。其余错误原样透出：「兜底成中文通用句」统一
 * 由渲染层 formatAppUpdateError 末尾处理，那里才有完整的已知文案表，
 * 主进程不在这里抢折，否则会埋掉渲染层能精确翻译的系统文案。
 */
function normalizeAppUpdateErrorMessage(error: unknown, fileMarker: string): string {
  const fsCode = readNodeFsErrorCode(error);
  if (fsCode) {
    return `${fileMarker}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${fsCode}`;
  }
  return error instanceof Error ? error.message : '';
}

function formatUpdateUrlForLog(rawUrl: string): string {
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

export const INSTALLATION_UUID_KEY = 'installation_uuid';
const APP_UPDATE_TEST_CURRENT_VERSION_ENVS = [
  'NEXTWORK_UPDATE_CURRENT_VERSION',
  'LOBSTERAI_UPDATE_CURRENT_VERSION',
];
export const APP_UPDATE_READY_FILE_KEY_PREFIX = 'app_update_ready_file';
const APP_UPDATE_FILE_PREFIXES = ['konikoni-update-', 'nextwork-update-', 'lobsterai-update-'];

type StoredReadyFile = {
  version: string;
  filePath: string;
  fileHash: string;
  /**
   * 文件指纹（size + mtime），用来免掉重复的全量 sha256。
   * 2026-10-10：安装包 545MB。启动时构造函数里整读算 hash（1.1s，同步阻塞主线程），
   * 之后每次 checkNow 又用流式读重算一遍，单次 10~58s（64KB 分片被杀软逐片扫，
   * 比整读慢几十倍），把 event loop 冻了 17.5s，Windows 直接弹「未响应」。
   * fileHash 本身就是下载完成后从这一个本地文件算出来的，所以 size+mtime
   * 一致已经能证明文件自那以后没被换过，不必再整份重读。
   * 老记录没有这两个字段，首次 restore 会整读核一次并就地回填。
   */
  fileSize?: number;
  fileMtimeMs?: number;
  info?: AppUpdateInfo;
  windowsInstallerUrlPolicyReceipt?: WindowsInstallerUrlPolicyReceipt;
  /** Set when the user launched an install; lets the next startup detect an install that never completed. */
  installAttempted?: boolean;
  /**
   * 真正拉起过安装器的次数（与 installAttempted 在同一处 +1）。
   *
   * 2026-10-20 线上案例：生产包（0.3.3）被本地 testMode 残留拽到测试更新源，每轮都
   * 下载 NextWork-Test 包、拉起测试安装器——装的是另一个产品，本产品版本号从来没变
   * 过。旧逻辑只认「版本没到位 ⇒ 保留 Ready」，于是每次启动都恢复成「上次更新未完成，
   * 请重新安装」，用户点一辈子也升不上去。
   *
   * 计数到 APP_UPDATE_INSTALL_ATTEMPT_LIMIT 即判定这次更新无效：清掉记录与缓存包，
   * 报 APP_UPDATE_INSTALL_NO_EFFECT_ERROR，让循环停下来。安装器压根没启动成功
   * （UAC 被拒等）不算一次尝试，那条路会把这个计数回退掉。
   */
  installAttemptCount?: number;
  /**
   * 下载这个安装包时正在运行的应用版本。
   *
   * 2026-10-20 线上案例：测试机在 1.0.3 上下载了 1.0.4 的包（记录由此写下），
   * 随后卸载、装回 1.0.1。userData 不随卸载清理，于是启动时那条「1.0.4 > 1.0.1」
   * 的记录被 restoreStoredReadyState 当成「有待装更新」恢复成 Ready，侧边栏摆出
   * 「更新已就绪 v1.0.4」+ 那颗绿色「重启完成更新」——而服务端按灰度给这个账号的
   * 是 1.0.3（所以「关于-检查更新」显示的是对的，它走了服务端核对）。
   *
   * 「比当前版本新」只在**同一个安装周期内**才等于「有可用更新」。这份记录跨过了
   * 一次卸载/覆盖安装，它就只是上一个版本的垃圾。用下载当时的版本号把这两个
   * 情形分开：相等 = 本版本运行期间下载的，可信；不等 = 跨安装周期残留，丢弃。
   *
   * 老记录没有这个字段：一律按不可信处理（重新下载一次，只会多一次下载）。
   */
  downloadedFromVersion?: string;
};

type ReadyWindowsInstallerTrust = {
  version: string;
  filePath: string;
  fileHash: string;
  receipt: WindowsInstallerUrlPolicyReceipt;
};

const initialState = (): AppUpdateRuntimeState => ({
  status: AppUpdateStatus.Idle,
  source: null,
  info: null,
  progress: null,
  readyFilePath: null,
  readyFileHash: null,
  errorMessage: null,
});

export class AppUpdateCoordinator {
  private state: AppUpdateRuntimeState = initialState();
  private readonly store: SqliteStore;
  private readyWindowsInstallerTrust: ReadyWindowsInstallerTrust | null = null;
  private autoOpenReadyModal = false;
  private completedUpdateVersion: string | null = null;
  private flowSequence = 0;
  private activeFlowId = 0;
  private activeFlowSource: AppUpdateSource | null = null;

  constructor(store: SqliteStore) {
    this.store = store;
    this.restoreStoredReadyState();
  }

  getState(): AppUpdateRuntimeState {
    return { ...this.state };
  }

  shouldAutoOpenReadyModal(): boolean {
    return this.autoOpenReadyModal;
  }

  consumeAutoOpenReadyModal(): void {
    this.autoOpenReadyModal = false;
  }

  /**
   * Version of an update that finished installing right before this launch
   * (the app is now running that version), or null. Consumed once so the
   * renderer shows its "updated" notice a single time.
   */
  consumeCompletedUpdateVersion(): string | null {
    const version = this.completedUpdateVersion;
    this.completedUpdateVersion = null;
    return version;
  }

  async checkNow(options?: { manual?: boolean; userId?: string | null }): Promise<AppUpdateCheckResult> {
    const targetSource = options?.manual === true ? AppUpdateSource.Manual : AppUpdateSource.Auto;
    console.log(
      `[AppUpdate] checkNow started, manual=${options?.manual === true}, status=${this.state.status}, source=${this.state.source ?? 'none'}, readyFilePath=${this.state.readyFilePath ?? 'none'}`,
    );
    if (this.isUpdateDisabled()) {
      console.log('[AppUpdate] updates are disabled by enterprise config');
      const state = this.resetToIdle();
      return { success: true, state, updateFound: false };
    }

    if (options?.manual === true && this.state.source === AppUpdateSource.Auto) {
      if (this.state.status === AppUpdateStatus.Downloading) {
        console.log('[AppUpdate] manual check is preempting active auto download');
        const cancelled = cancelActiveDownload();
        console.log(`[AppUpdate] auto download cancel requested by manual check, cancelled=${cancelled}`);
      } else if (this.state.status === AppUpdateStatus.Checking) {
        console.log('[AppUpdate] manual check is preempting active auto check before download');
      } else if (this.state.status === AppUpdateStatus.Installing) {
        console.log('[AppUpdate] manual check cannot preempt auto install already in progress');
        return { success: true, state: this.getState(), updateFound: this.state.info !== null };
      }
    }

    if (
      (this.state.status === AppUpdateStatus.Downloading || this.state.status === AppUpdateStatus.Installing) &&
      this.state.source === targetSource
    ) {
      console.log(`[AppUpdate] returning existing active ${targetSource} flow without starting a new check`);
      return { success: true, state: this.getState(), updateFound: this.state.info !== null };
    }

    const previousState = this.getState();
    const flowId = this.beginFlow(
      targetSource,
      options?.manual === true ? 'manual-check' : 'auto-check',
    );
    this.setState({
      ...this.state,
      status: AppUpdateStatus.Checking,
      source: targetSource,
      errorMessage: null,
    });

    try {
      const currentVersion = this.resolveCurrentVersion();
      const info = await this.fetchUpdateInfo(currentVersion, options?.manual === true, options?.userId);
      if (!this.isFlowActive(flowId, targetSource)) {
        console.log(
          `[AppUpdate] ignoring stale check result after fetch, flowId=${flowId}, source=${targetSource}, activeFlowId=${this.activeFlowId}, activeSource=${this.activeFlowSource ?? 'none'}`,
        );
        return { success: true, state: this.getState(), updateFound: this.getState().info !== null };
      }
      if (!info) {
        // fetchUpdateInfo returns null only on a successful, authoritative
        // "you are up to date" response (HTTP 200, code 0, latestVersion <=
        // currentVersion). Transient network/HTTP failures throw and are
        // handled by the catch block's keepReady logic below, so reaching
        // here means the server genuinely has no newer version. Clear any
        // stale persisted installer — both the sqlite record and the cached
        // file on disk — so it cannot resurface as a "ready" popup on the
        // next launch (e.g. after the user deleted the installer, or the
        // release was rolled back on the server after it was downloaded).
        console.log('[AppUpdate] no update available, clearing stale ready update if any');
        await this.clearAllStoredReadyFiles();
        const state = this.setState({
          ...initialState(),
          source: targetSource,
        });
        return { success: true, state, updateFound: false };
      }

      const updateFound = true;
      const matchingReadyFile = await this.resolveMatchingReadyFile(
        previousState,
        targetSource,
        info,
      );
      if (!this.isFlowActive(flowId, targetSource)) {
        console.log(
          `[AppUpdate] ignoring stale check result after ready-file resolution, flowId=${flowId}, source=${targetSource}, activeFlowId=${this.activeFlowId}, activeSource=${this.activeFlowSource ?? 'none'}`,
        );
        return { success: true, state: this.getState(), updateFound: this.getState().info !== null };
      }

      if (matchingReadyFile) {
        console.log(
          `[AppUpdate] reusing ready file for version ${info.latestVersion}: ${matchingReadyFile.filePath}`,
        );
        this.bindReadyWindowsInstallerTrust(matchingReadyFile);
        const state = this.setState({
          ...previousState,
          info,
          status: AppUpdateStatus.Ready,
          source: targetSource,
          readyFilePath: matchingReadyFile.filePath,
          readyFileHash: matchingReadyFile.fileHash,
          errorMessage: null,
        });
        return { success: true, state, updateFound };
      }

      console.log(
        `[AppUpdate] no reusable ready file found for version ${info.latestVersion}, previousReadyFilePath=${previousState.readyFilePath ?? 'none'}`,
      );
      const existingReadyFile = this.getStoredReadyFile(targetSource);
      if (existingReadyFile?.filePath) {
        await this.cleanupReadyFile(existingReadyFile.filePath);
      }
      this.clearStoredReadyFile(targetSource);
      await this.pruneCachedInstallerFiles(targetSource);

      if (!this.canPredownload(info.url)) {
        const state = this.setState({
          status: AppUpdateStatus.Available,
          source: targetSource,
          info,
          progress: null,
          readyFilePath: null,
          readyFileHash: null,
          errorMessage: null,
        });
        return { success: true, state, updateFound };
      }

      if (options?.manual === true) {
        const state = this.setState({
          status: AppUpdateStatus.Available,
          source: targetSource,
          info,
          progress: null,
          readyFilePath: null,
          readyFileHash: null,
          errorMessage: null,
        });
        return { success: true, state, updateFound };
      }

      const state = await this.startDownload(info, flowId, targetSource);
      return { success: true, state, updateFound };
    } catch (error) {
      if (!this.isFlowActive(flowId, targetSource)) {
        console.log(
          `[AppUpdate] ignoring stale check failure, flowId=${flowId}, source=${targetSource}, activeFlowId=${this.activeFlowId}, activeSource=${this.activeFlowSource ?? 'none'}`,
        );
        return { success: true, state: this.getState(), updateFound: this.getState().info !== null };
      }
      console.error('[AppUpdate] check failed:', error);
      const message = error instanceof Error ? error.message : APP_UPDATE_CHECK_FAILED_ERROR;
      // A failed availability check must not invalidate an already downloaded
      // and verified installer. Demoting Ready to Error here used to strand
      // the update: installReadyUpdate rejects non-Ready states, so every
      // retry failed instantly until the next successful check (e.g. the
      // resume-time check that fails with ERR_NETWORK_IO_SUSPENDED).
      const keepReady =
        previousState.status === AppUpdateStatus.Ready
        && previousState.readyFilePath != null
        && previousState.readyFileHash != null;
      if (keepReady) {
        console.warn(
          `[AppUpdate] check failed but a verified ready update exists, keeping Ready state for version ${previousState.info?.latestVersion ?? 'unknown'}`,
        );
      }
      const state = this.setState({
        ...previousState,
        status: keepReady
          ? AppUpdateStatus.Ready
          : previousState.info
            ? AppUpdateStatus.Error
            : AppUpdateStatus.Idle,
        errorMessage: keepReady ? null : message,
      });
      return {
        success: false,
        state,
        updateFound: previousState.info !== null,
        error: message,
      };
    }
  }

  async retryDownload(): Promise<AppUpdateRuntimeState> {
    if (!this.state.info) {
      return this.getState();
    }
    if (!this.canPredownload(this.state.info.url)) {
      return this.getState();
    }
    if (this.state.status === AppUpdateStatus.Downloading || this.state.status === AppUpdateStatus.Installing) {
      return this.getState();
    }
    const source = this.state.source ?? AppUpdateSource.Auto;
    const flowId = this.beginFlow(source, 'retry-download');
    void this.startDownload(this.state.info, flowId, source);
    return this.getState();
  }

  async installReadyUpdate(): Promise<{
    success: boolean;
    state: AppUpdateRuntimeState;
    error?: string;
  }> {
    // Error with a verified ready file stays installable (defense in depth
    // for any path that lands there): the hash and the Windows URL-policy
    // receipt are re-validated below before the installer launches. Other
    // non-Ready states stay rejected so e.g. a second click during
    // Installing cannot double-launch the installer.
    const installableFromError =
      this.state.status === AppUpdateStatus.Error && this.state.readyFileHash != null;
    if (
      !this.state.readyFilePath
      || (this.state.status !== AppUpdateStatus.Ready && !installableFromError)
    ) {
      console.warn(
        `[AppUpdate] install rejected: status=${this.state.status}, readyFilePath=${this.state.readyFilePath ?? 'none'}, readyFileHash=${this.state.readyFileHash != null ? 'present' : 'none'}`,
      );
      return {
        success: false,
        state: this.getState(),
        error: APP_UPDATE_INSTALL_NOT_READY_ERROR,
      };
    }

    const filePath = this.state.readyFilePath;
    const readyInfo = this.state.info;
    const readyFileHash = this.state.readyFileHash;
    const readyReceipt = this.getReadyWindowsInstallerReceipt({
      version: readyInfo?.latestVersion ?? '',
      filePath,
      fileHash: readyFileHash ?? '',
      source: this.state.source,
    });
    if (!this.isTrustedWindowsReadyInstallerInfo(readyInfo ?? undefined, readyReceipt)) {
      const source = this.state.source;
      await this.cleanupReadyFile(filePath);
      this.clearStoredReadyFile(source);
      this.readyWindowsInstallerTrust = null;
      const state = this.setState({
        status: AppUpdateStatus.Error,
        source,
        info: null,
        progress: null,
        readyFilePath: null,
        readyFileHash: null,
        errorMessage: APP_UPDATE_URL_UNTRUSTED_ERROR,
      });
      return {
        success: false,
        state,
        error: APP_UPDATE_URL_UNTRUSTED_ERROR,
      };
    }
    if (
      readyFileHash == null
      || !(await this.isReadyFileValid(filePath, {
        fileHash: readyFileHash,
        ...this.getStoredReadyFileFingerprint(this.state.source),
      }))
    ) {
      const source = this.state.source;
      await this.cleanupReadyFile(filePath);
      this.clearStoredReadyFile(source);
      this.readyWindowsInstallerTrust = null;
      const message = APP_UPDATE_FILE_INVALID_ERROR;
      const state = this.setState({
        status: AppUpdateStatus.Available,
        source,
        info: readyInfo,
        progress: null,
        readyFilePath: null,
        readyFileHash: null,
        errorMessage: message,
      });
      return {
        success: false,
        state,
        error: message,
      };
    }
    this.setState({
      ...this.state,
      status: AppUpdateStatus.Installing,
      errorMessage: null,
    });

    // Persist the attempt before launching the installer. If the app quits
    // but the installer never completes, the next startup restores a Ready
    // state with installIncomplete set so the UI can re-prompt the user.
    if (readyInfo && readyFileHash) {
      const previousReadyFile = this.getStoredReadyFile(this.state.source);
      this.setStoredReadyFile({
        version: readyInfo.latestVersion,
        filePath,
        fileHash: readyFileHash,
        // 记下指纹，供下次启动/下次检查走短路。
        ...(await this.readReadyFileFingerprint(filePath)),
        info: readyInfo,
        windowsInstallerUrlPolicyReceipt: readyReceipt,
        installAttempted: true,
        // 含本次已经试过几次。下次启动若版本仍未变，restore 靠它决定是再给一次
        // 机会，还是判定这次更新根本装不进去（装错产品/被静默拒绝）。
        installAttemptCount: (previousReadyFile?.installAttemptCount ?? 0) + 1,
        // 这条记录是重写而不是新下载：下载时写下的「下载自哪个版本」必须原样带走，
        // 否则下一次 restore 会因为字段缺失而把一份仍然合法的安装包当残留丢掉。
        downloadedFromVersion:
          previousReadyFile?.downloadedFromVersion
          ?? this.resolveCurrentVersion(),
      });
    }

    // [PrefCarry] 1120：跨 profile 更新的外观偏好携带。安装器启动前在当前
    // userData 落 handoff 标记（记录来源 profile）。新版本若换了 profile
    // （如 dev → test 渠道包），启动时凭它从旧库携带 theme/language/字号；
    // 同 profile 更新则启动时直接清掉。best-effort，失败不阻塞安装。
    writeProfileHandoffMarker(app.getPath('userData'), APP_PROFILE);

    try {
      await installUpdate(filePath, {
        expectedVersion: readyInfo?.latestVersion,
        noDefenderExclusion: this.isDefenderExclusionDisabled(),
      });
      return { success: true, state: this.getState() };
    } catch (error) {
      console.error('[AppUpdate] install failed:', error);
      const message = normalizeAppUpdateErrorMessage(error, APP_UPDATE_INSTALL_FILE_ERROR)
        || APP_UPDATE_INSTALL_FAILED_ERROR;

      // The verified installer usually survives a failed launch (e.g. the user
      // dismissed the UAC prompt on Windows), so return to Ready and let the
      // user retry the install without re-downloading. Only fall back to
      // Available when the file is gone or corrupted.
      const fileIntact =
        readyFileHash != null
        && (await this.isReadyFileValid(filePath, {
          fileHash: readyFileHash,
          ...this.getStoredReadyFileFingerprint(this.state.source),
        }));
      if (fileIntact) {
        // 安装器没启动起来（UAC 被拒、被安全带拦、文件被占用等），应用根本没退出，
        // 所以刚才写下的那次「已尝试安装」必须回退：否则下次启动会把它算成「装过但
        // 版本没变」，白白吃掉一次重试预算（APP_UPDATE_INSTALL_ATTEMPT_LIMIT）。
        const storedReadyFile = this.getStoredReadyFile(this.state.source);
        if (storedReadyFile?.installAttempted === true) {
          this.setStoredReadyFile({
            ...storedReadyFile,
            installAttempted: false,
            installAttemptCount: Math.max(0, (storedReadyFile.installAttemptCount ?? 1) - 1),
          });
        }
        const state = this.setState({
          ...this.state,
          status: AppUpdateStatus.Ready,
          errorMessage: message,
        });
        return { success: false, state, error: message };
      }

      console.warn(`[AppUpdate] ready file is no longer valid after failed install: ${filePath}`);
      this.clearStoredReadyFile(this.state.source);
      const state = this.setState({
        ...this.state,
        status: AppUpdateStatus.Available,
        progress: null,
        readyFilePath: null,
        readyFileHash: null,
        errorMessage: message,
      });
      return { success: false, state, error: message };
    }
  }

  private resetToIdle(): AppUpdateRuntimeState {
    const previousReadyFilePath = this.state.readyFilePath;
    const previousSource = this.state.source;
    const state = this.setState(initialState());
    if (previousReadyFilePath) {
      void this.cleanupReadyFile(previousReadyFilePath);
    }
    this.clearStoredReadyFile(previousSource);
    this.readyWindowsInstallerTrust = null;
    return state;
  }

  /**
   * Clear persisted ready-file records and cached installer files for every
   * source. Called when the server authoritatively confirms the app is up to
   * date, so a stale downloaded installer can no longer resurface as a
   * "ready" popup on the next launch.
   */
  private async clearAllStoredReadyFiles(): Promise<void> {
    for (const source of [AppUpdateSource.Manual, AppUpdateSource.Auto]) {
      const stored = this.getStoredReadyFile(source);
      if (stored?.filePath) {
        await this.cleanupReadyFile(stored.filePath);
      }
      this.clearStoredReadyFile(source);
    }
    this.readyWindowsInstallerTrust = null;
    await this.pruneCachedInstallerFiles(null);
  }

  private async startDownload(
    info: AppUpdateInfo,
    flowId: number,
    source: AppUpdateSource,
  ): Promise<AppUpdateRuntimeState> {
    console.log(
      `[AppUpdate] startDownload requested, flowId=${flowId}, source=${source}, version=${info.latestVersion}, url=${formatUpdateUrlForLog(info.url)}`,
    );
    this.setState({
      status: AppUpdateStatus.Downloading,
      source,
      info,
      progress: null,
      readyFilePath: null,
      readyFileHash: null,
      errorMessage: null,
    });
    this.readyWindowsInstallerTrust = null;

    try {
      const download = await downloadUpdate(
        info.url,
        source,
        progress => {
          if (!this.isFlowActive(flowId, source)) {
            console.log(
              `[AppUpdate] ignoring stale download progress, flowId=${flowId}, source=${source}, activeFlowId=${this.activeFlowId}, activeSource=${this.activeFlowSource ?? 'none'}`,
            );
            return;
          }
          this.setState({
            ...this.state,
            status: AppUpdateStatus.Downloading,
            source,
            info,
            progress,
            errorMessage: null,
          });
        },
      );
      const filePath = download.filePath;
      if (!this.isFlowActive(flowId, source)) {
        console.log(
          `[AppUpdate] ignoring stale download completion, flowId=${flowId}, source=${source}, filePath=${filePath}`,
        );
        return this.getState();
      }

      // 下载刚结束，整读一次算权威 hash。545MB 同步整读约 1.1s，而流式分片会被
      // 杀软逐片扫描，同一文件实测要 58s —— 这里同步是划算的。
      const fileHash = this.computeFileHashSync(filePath);
      console.log(
        `[AppUpdate] download completed, flowId=${flowId}, source=${source}, version=${info.latestVersion}, filePath=${filePath}, fileHash=${fileHash}`,
      );
      const storedReadyFile: StoredReadyFile = {
        version: info.latestVersion,
        filePath,
        fileHash,
        // 权威指纹在这里定下来：之后所有校验都靠它短路，不再重读整包。
        ...(await this.readReadyFileFingerprint(filePath)),
        info,
        windowsInstallerUrlPolicyReceipt:
          download.windowsInstallerUrlPolicyReceipt,
        // 记下下载当时跑的是哪个版本，restoreStoredReadyState 靠它区分
        // 「本版本下载的包」与「上一个安装周期留下的包」。
        downloadedFromVersion: this.resolveCurrentVersion(),
      };
      this.setStoredReadyFile(storedReadyFile);
      this.bindReadyWindowsInstallerTrust(storedReadyFile);
      await this.pruneCachedInstallerFiles(source, [filePath]);
      this.autoOpenReadyModal = true;
      return this.setState({
        status: AppUpdateStatus.Ready,
        source,
        info,
        progress: null,
        readyFilePath: filePath,
        readyFileHash: fileHash,
        errorMessage: null,
      });
    } catch (error) {
      if (!this.isFlowActive(flowId, source)) {
        console.log(
          `[AppUpdate] ignoring stale download failure, flowId=${flowId}, source=${source}, error=${error instanceof Error ? error.message : String(error)}`,
        );
        return this.getState();
      }
      const cancelled = error instanceof Error && error.message === APP_UPDATE_DOWNLOAD_CANCELLED_ERROR;
      if (cancelled) {
        console.log(`[AppUpdate] download cancelled for active flow, flowId=${flowId}, source=${source}`);
        this.clearStoredReadyFile(source);
        return this.setState({
          status: AppUpdateStatus.Available,
          source,
          info,
          progress: null,
          readyFilePath: null,
          readyFileHash: null,
          errorMessage: null,
        });
      }

      console.error('[AppUpdate] background download failed:', error);
      this.clearStoredReadyFile(source);
      return this.setState({
        status: AppUpdateStatus.Error,
        source,
        info,
        progress: null,
        readyFilePath: null,
        readyFileHash: null,
        errorMessage: normalizeAppUpdateErrorMessage(error, APP_UPDATE_DOWNLOAD_FILE_ERROR)
          || APP_UPDATE_DOWNLOAD_FAILED_ERROR,
      });
    }
  }

  private async fetchUpdateInfo(
    currentVersion: string,
    manual: boolean,
    userId?: string | null,
  ): Promise<AppUpdateInfo | null> {
    const baseUrl = manual ? getManualUpdateCheckUrl() : getUpdateCheckUrl();
    const qs = this.getUpdateQueryString(userId, currentVersion);
    const url = qs ? `${baseUrl}?${qs}` : baseUrl;
    console.log(`[AppUpdate] checking update, currentVersion=${currentVersion}, url=${url}`);

    const response = await session.defaultSession.fetch(url, {
      method: 'GET',
      headers: this.getUpdateCheckHeaders(),
    });

    if (!response.ok) {
      throw new Error(`${APP_UPDATE_CHECK_HTTP_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${response.status}`);
    }

    const payload = (await response.json()) as UpdateApiResponse;
    if (payload.code !== 0) {
      throw new Error(`${APP_UPDATE_CHECK_CODE_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${payload.code ?? 'unknown'}`);
    }

    const value = payload.data?.value;
    const latestVersion = value?.version?.trim();
    if (!latestVersion || !this.isNewerVersion(latestVersion, currentVersion)) {
      console.log(
        `[AppUpdate] no update available, latestVersion=${latestVersion || 'N/A'}, currentVersion=${currentVersion}`,
      );
      return null;
    }

    const toEntry = (log?: ChangeLogLang) => ({
      title: typeof log?.title === 'string' ? log.title : '',
      content: Array.isArray(log?.content) ? log.content : [],
    });

    const result: AppUpdateInfo = {
      latestVersion,
      date: value?.date?.trim() || '',
      changeLog: {
        zh: toEntry(value?.changeLog?.ch),
        en: toEntry(value?.changeLog?.en),
      },
      url: this.getPlatformDownloadUrl(value),
    };
    console.log(
      `[AppUpdate] update available: ${currentVersion} -> ${latestVersion}, downloadUrl=${formatUpdateUrlForLog(result.url)}`,
    );
    return result;
  }

  private getPlatformDownloadUrl(
    value: NonNullable<NonNullable<UpdateApiResponse['data']>['value']> | undefined,
  ): string {
    if (process.platform === 'darwin') {
      const download = process.arch === 'arm64' ? value?.macArm : value?.macIntel;
      return download?.url?.trim() || getFallbackDownloadUrl();
    }

    if (process.platform === 'win32') {
      const candidate = value?.windowsX64?.url?.trim();
      if (!candidate) {
        return getFallbackDownloadUrl();
      }
      // 服务端可以只发下载落地页（/download-list、带 # 的官网页面）而不发
      // 安装包直链。落地页是给浏览器打开的，不是能下载执行的 .exe，撞不过
      // 安装包传输层校验——2026-11-04 测试服把 3.0.0 的 windowsX64 指到
      // https://konikoni-test.zoellent.com/download-list，这里判
      // invalid-extension 直接 throw，整次更新检查失败，用户连"有新版本"
      // 都看不到。macOS 分支从不校验 URL，落地页一直正常，这是 Windows
      // 一侧独有的缺口。校验只约束能自动下载执行的直链，落地页原样放行，
      // 由渲染层的 isManualDownloadUrl 分支走 openExternal。
      if (isManualDownloadUrl(candidate)) {
        return candidate;
      }
      try {
        assertTrustedWindowsInstallerUrl(candidate);
      } catch (error) {
        const reason = error instanceof AppUpdateUrlUntrustedError
          ? error.reason
          : 'unknown';
        console.error(
          `[AppUpdate] update API returned an unsafe Windows installer URL, reason=${reason}`,
        );
        throw error;
      }
      // 第二道闸：这个包必须是本机这个渠道的。生产包拿到测试渠道的地址，说明
      // 更新源被带偏了（本地 testMode 残留、或环境身份判错），装下去只会把另一个
      // 产品装上、本产品一行不动，重启后又"检测到新版本"——2026-10-20 线上死循环。
      // 这里 throw 而不是降级到手动下载页：下发了错渠道的包就是配置事故，要响。
      try {
        assertOwnedWindowsInstallerChannel(candidate, APP_PROFILE);
      } catch (error) {
        console.error(
          `[AppUpdate] update API offered an installer from another channel: ${formatUpdateUrlForLog(candidate)}, appProfile=${APP_PROFILE}`,
        );
        throw error;
      }
      return candidate;
    }

    return getFallbackDownloadUrl();
  }

  private canPredownload(url: string): boolean {
    if (process.platform !== 'darwin' && process.platform !== 'win32') {
      return false;
    }
    return this.isDirectInstallerUrl(url);
  }

  private isDirectInstallerUrl(url: string): boolean {
    if (!url || isManualDownloadUrl(url)) {
      return false;
    }
    if (process.platform === 'darwin') {
      try {
        return new URL(url).pathname.toLowerCase().endsWith('.dmg');
      } catch {
        return false;
      }
    }
    if (process.platform === 'win32') {
      return validateWindowsInstallerUrl(url).trusted;
    }
    return false;
  }

  private isUpdateDisabled(): boolean {
    const enterprise = this.store.get<{ disableUpdate?: boolean }>('enterprise_config');
    return enterprise?.disableUpdate === true;
  }

  private isDefenderExclusionDisabled(): boolean {
    const enterprise = this.store.get<{ disableDefenderExclusion?: boolean }>('enterprise_config');
    return enterprise?.disableDefenderExclusion === true;
  }

  private resolveCurrentVersion(): string {
    for (const envName of APP_UPDATE_TEST_CURRENT_VERSION_ENVS) {
      const overriddenVersion = process.env[envName]?.trim();
      if (overriddenVersion) {
        console.log(
          `[AppUpdate] using overridden current version from ${envName}: ${overriddenVersion}`,
        );
        return overriddenVersion;
      }
    }

    return app.getVersion();
  }

  private getUpdateQueryString(userId?: string | null, version?: string): string {
    const params = new URLSearchParams();
    const installationId = this.getOrCreateInstallationId();
    if (installationId) {
      params.append('uuid', installationId);
    }
    if (userId) {
      params.append('userId', userId);
    }
    if (version) {
      params.append('version', version);
    }
    const { firstKeyfrom, latestKeyfrom } = getKeyfromAttribution(this.store);
    params.set('firstKeyfrom', firstKeyfrom);
    params.set('latestKeyfrom', latestKeyfrom);
    return params.toString();
  }

  private getUpdateCheckHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    const accessToken = this.getAccessToken();
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
    return headers;
  }

  private getAccessToken(): string | null {
    try {
      const tokens = this.store.get<StoredAuthTokens | null>('auth_tokens');
      const accessToken = typeof tokens?.accessToken === 'string'
        ? tokens.accessToken.trim()
        : '';
      return accessToken || null;
    } catch (error) {
      console.warn('[AppUpdate] failed to read auth token for update check:', error);
      return null;
    }
  }

  private getOrCreateInstallationId(): string | null {
    try {
      const existing = this.store.get<string>(INSTALLATION_UUID_KEY);
      if (typeof existing === 'string' && existing.trim()) {
        return existing;
      }
      const nextId = crypto.randomUUID();
      this.store.set(INSTALLATION_UUID_KEY, nextId);
      return nextId;
    } catch (error) {
      console.warn('[AppUpdate] failed to get installation uuid:', error);
      return null;
    }
  }

  private isNewerVersion(latestVersion: string, currentVersion: string): boolean {
    return this.compareVersions(latestVersion, currentVersion) > 0;
  }

  private compareVersions(a: string, b: string): number {
    const aParts = this.toVersionParts(a);
    const bParts = this.toVersionParts(b);
    const maxLength = Math.max(aParts.length, bParts.length);

    for (let index = 0; index < maxLength; index += 1) {
      const left = aParts[index] ?? 0;
      const right = bParts[index] ?? 0;
      if (left > right) return 1;
      if (left < right) return -1;
    }

    return 0;
  }

  private toVersionParts(version: string): number[] {
    return version.split('.').map(part => {
      const match = part.trim().match(/^\d+/);
      return match ? Number.parseInt(match[0], 10) : 0;
    });
  }

  private setState(nextState: AppUpdateRuntimeState): AppUpdateRuntimeState {
    this.state = { ...nextState };
    const snapshot = this.getState();
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(AppUpdateIpc.StateChanged, snapshot);
      }
    }
    return snapshot;
  }

  private beginFlow(source: AppUpdateSource, reason: string): number {
    const flowId = ++this.flowSequence;
    this.activeFlowId = flowId;
    this.activeFlowSource = source;
    console.log(`[AppUpdate] begin flow, flowId=${flowId}, source=${source}, reason=${reason}`);
    return flowId;
  }

  private isFlowActive(flowId: number, source: AppUpdateSource): boolean {
    return this.activeFlowId === flowId && this.activeFlowSource === source;
  }

  private async cleanupReadyFile(filePath: string): Promise<void> {
    if (!filePath) {
      return;
    }
    if (!this.isExpectedReadyInstallerPath(filePath)) {
      console.warn(
        `[AppUpdate] refused to delete a ready-file path outside the managed update cache: ${filePath}`,
      );
      return;
    }
    try {
      await fs.promises.unlink(filePath);
    } catch {
      // Best effort cleanup only.
    }
  }

  /**
   * Hand an ineffective-update installer to Finder as the user's manual exit.
   *
   * 2026-11-20 macOS field case: two failed automatic attempts left the user
   * with nothing — no error surfacing, a 613MB re-download, and another
   * failure. The resolution was a colleague copying the app bundle by hand.
   * When the retry budget is spent the cached installer is still intact
   * (hash/fingerprint verified), so open it in Finder: on macOS the DMG
   * mounts and the user drags the app into /Applications; on Windows the
   * NSIS wizard runs interactively. Best effort — a failure here only logs,
   * the Error state (update-install-no-effect) is already informing the user.
   */
  private async openIneffectiveUpdateForManualInstall(filePath: string): Promise<void> {
    try {
      const openError = await shell.openPath(filePath);
      if (openError) {
        console.warn(`[AppUpdate] failed to open ineffective-update installer: ${openError}`);
        shell.showItemInFolder(filePath);
      }
    } catch (error) {
      console.warn('[AppUpdate] failed to reveal ineffective-update installer:', error);
    }
  }

  private getUpdateCacheDir(): string {
    return path.join(app.getPath('userData'), 'updates');
  }

  private isCachedInstallerForSource(filename: string, source: AppUpdateSource | null): boolean {
    const matchedPrefix = APP_UPDATE_FILE_PREFIXES.find(prefix => filename.startsWith(prefix));
    if (!matchedPrefix) {
      return false;
    }
    if (source == null) {
      return true;
    }
    if (filename.startsWith(`${matchedPrefix}${source}-`)) {
      return true;
    }
    return APP_UPDATE_FILE_PREFIXES.some(
      prefix => filename.startsWith(prefix) && /^\d+/.test(filename.slice(prefix.length)),
    );
  }

  private isExpectedReadyInstallerPath(filePath: string): boolean {
    const cacheDir = path.resolve(this.getUpdateCacheDir());
    const resolvedFilePath = path.resolve(filePath);
    const normalize = (value: string) =>
      process.platform === 'win32' ? value.toLowerCase() : value;
    if (normalize(path.dirname(resolvedFilePath)) !== normalize(cacheDir)) {
      return false;
    }

    const filename = path.basename(resolvedFilePath);
    if (!this.isCachedInstallerForSource(filename, null)) {
      return false;
    }
    const extension = path.extname(filename).toLowerCase();
    if (process.platform === 'win32') {
      return extension === '.exe';
    }
    if (process.platform === 'darwin') {
      return extension === '.dmg';
    }
    return extension === '.exe' || extension === '.dmg';
  }

  private async pruneCachedInstallerFiles(
    source: AppUpdateSource | null,
    keepFilePaths: string[] = [],
  ): Promise<void> {
    const keepSet = new Set(keepFilePaths.filter(Boolean).map(filePath => path.resolve(filePath)));
    const cacheDir = this.getUpdateCacheDir();

    try {
      const entries = await fs.promises.readdir(cacheDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith(MAC_UPDATE_MOUNT_DIR_PREFIX)) {
          // Explicit mount point dir left behind by a failed macOS install.
          // rmdir only succeeds once nothing is mounted there, so a live
          // mount is never disturbed.
          await fs.promises.rmdir(path.resolve(cacheDir, entry.name)).catch(() => {});
          continue;
        }
        if (!entry.isFile()) {
          continue;
        }
        if (!this.isCachedInstallerForSource(entry.name, source)) {
          continue;
        }
        const entryPath = path.resolve(cacheDir, entry.name);
        if (keepSet.has(entryPath)) {
          continue;
        }
        await fs.promises.unlink(entryPath).catch(() => {});
        console.log(`[AppUpdate] pruned cached installer file: ${entryPath}`);
      }
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'ENOENT') {
        console.warn('[AppUpdate] failed to prune cached installer files:', error);
      }
    }
  }

  private async resolveMatchingReadyFile(
    previousState: AppUpdateRuntimeState,
    targetSource: AppUpdateSource,
    info: AppUpdateInfo,
  ): Promise<StoredReadyFile | null> {
    const latestVersion = info.latestVersion;
    console.log(
      `[AppUpdate] resolveMatchingReadyFile started, targetSource=${targetSource}, previousStatus=${previousState.status}, previousSource=${previousState.source ?? 'none'}, previousVersion=${previousState.info?.latestVersion ?? 'none'}, latestVersion=${latestVersion}, url=${info.url}`,
    );
    const inMemoryReadyFile =
      previousState.source === targetSource &&
      previousState.status === AppUpdateStatus.Ready &&
      previousState.info?.latestVersion === latestVersion &&
      previousState.info?.url === info.url &&
      previousState.readyFilePath != null &&
      previousState.readyFileHash != null
        ? {
            version: latestVersion,
            filePath: previousState.readyFilePath,
            fileHash: previousState.readyFileHash,
            // 运行态 state 不带指纹，从持久化记录补一份，否则这里会回退成全量 hash。
            ...this.getStoredReadyFileFingerprint(targetSource),
            info: previousState.info,
            windowsInstallerUrlPolicyReceipt:
              this.getReadyWindowsInstallerReceipt({
                version: latestVersion,
                filePath: previousState.readyFilePath,
                fileHash: previousState.readyFileHash,
                source: previousState.source,
              }),
          }
        : null;

    if (inMemoryReadyFile) {
      console.log(
        `[AppUpdate] checking in-memory ready file: ${inMemoryReadyFile.filePath}`,
      );
      if (!this.isTrustedWindowsReadyInstallerInfo(
        inMemoryReadyFile.info,
        inMemoryReadyFile.windowsInstallerUrlPolicyReceipt,
      )) {
        await this.cleanupReadyFile(inMemoryReadyFile.filePath);
        this.clearStoredReadyFile(previousState.source);
        this.readyWindowsInstallerTrust = null;
      } else {
        const isValid = await this.isReadyFileValid(inMemoryReadyFile.filePath, inMemoryReadyFile);
        if (isValid) {
          console.log('[AppUpdate] in-memory ready file is valid');
          return inMemoryReadyFile;
        }
        console.warn('[AppUpdate] in-memory ready file is invalid');
      }
    }

    // A matching installer may have been downloaded by the other flow (e.g. a
    // manual check after the auto updater already fetched this version), so
    // consider both persisted records, preferring the target source's own.
    const candidateSources =
      targetSource === AppUpdateSource.Manual
        ? [AppUpdateSource.Manual, AppUpdateSource.Auto]
        : [AppUpdateSource.Auto, AppUpdateSource.Manual];
    for (const source of candidateSources) {
      const storedReadyFile = this.getStoredReadyFile(source);
      if (!storedReadyFile || storedReadyFile.version !== latestVersion) {
        console.log(
          `[AppUpdate] stored ready file mismatch, source=${source}, storedVersion=${storedReadyFile?.version ?? 'none'}, latestVersion=${latestVersion}`,
        );
        continue;
      }
      if (storedReadyFile.info?.url !== info.url) {
        console.warn(
          `[AppUpdate] stored ready file URL mismatch, source=${source}, storedUrl=${storedReadyFile.info?.url ?? 'none'}, latestUrl=${info.url}`,
        );
        await this.cleanupReadyFile(storedReadyFile.filePath);
        this.clearStoredReadyFile(source);
        continue;
      }

      console.log(
        `[AppUpdate] checking persisted ready file: ${storedReadyFile.filePath}`,
      );
      if (!this.isTrustedWindowsReadyInstallerInfo(
        storedReadyFile.info,
        storedReadyFile.windowsInstallerUrlPolicyReceipt,
      )) {
        await this.cleanupReadyFile(storedReadyFile.filePath);
        this.clearStoredReadyFile(source);
        continue;
      }
      const isValid = await this.isReadyFileValid(storedReadyFile.filePath, storedReadyFile);
      if (isValid) {
        console.log(`[AppUpdate] persisted ready file from source=${source} is valid`);
        return storedReadyFile;
      }

      console.warn(
        `[AppUpdate] persisted ready file is invalid, deleting: ${storedReadyFile.filePath}`,
      );
      await this.cleanupReadyFile(storedReadyFile.filePath);
      this.clearStoredReadyFile(source);
    }
    return null;
  }

  private async isReadyFileValid(
    filePath: string,
    expected: Pick<StoredReadyFile, 'fileHash' | 'fileSize' | 'fileMtimeMs'>,
  ): Promise<boolean> {
    try {
      if (!this.isExpectedReadyInstallerPath(filePath)) {
        console.warn(
          `[AppUpdate] ready file validation failed: path is outside the managed update cache, path=${filePath}`,
        );
        return false;
      }
      const stat = await fs.promises.lstat(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0) {
        console.warn(
          `[AppUpdate] ready file validation failed: file missing or empty, path=${filePath}`,
        );
        return false;
      }
      // 指纹命中即判定文件自下载以来没变，直接放行，不再整份重读算 sha256。
      // 安装包 545MB，全量 hash 一次 10~58s（2026-10-10 启动被它冻住 17.5s）。
      if (typeof expected.fileSize === 'number' && typeof expected.fileMtimeMs === 'number') {
        if (stat.size === expected.fileSize && stat.mtimeMs === expected.fileMtimeMs) {
          return true;
        }
        console.warn(
          `[AppUpdate] ready file validation failed: fingerprint mismatch, path=${filePath}, `
          + `expectedSize=${expected.fileSize}, actualSize=${stat.size}, `
          + `expectedMtimeMs=${expected.fileMtimeMs}, actualMtimeMs=${stat.mtimeMs}`,
        );
        return false;
      }
      // 老记录没有指纹：这一次走全量 hash，调用方随后会把指纹回填，之后不再重算。
      const actualHash = await this.computeFileHash(filePath);
      if (actualHash !== expected.fileHash) {
        console.warn(
          `[AppUpdate] ready file validation failed: hash mismatch, path=${filePath}, expectedHash=${expected.fileHash}, actualHash=${actualHash}`,
        );
      }
      return actualHash === expected.fileHash;
    } catch {
      console.warn(
        `[AppUpdate] ready file validation failed: stat/hash threw, path=${filePath}`,
      );
      return false;
    }
  }

  /** 读取 size+mtime 指纹；取不到就返回空对象，让校验走一次全量 hash 兜底。 */
  private async readReadyFileFingerprint(
    filePath: string,
  ): Promise<Pick<StoredReadyFile, 'fileSize' | 'fileMtimeMs'>> {
    try {
      const stat = await fs.promises.lstat(filePath);
      return { fileSize: stat.size, fileMtimeMs: stat.mtimeMs };
    } catch {
      return {};
    }
  }

  /**
   * 从持久化记录里取指纹。运行态 state 不存这两个字段，校验前统一到这里补，
   * 避免为了快速路径去改 AppUpdateRuntimeState。
   */
  private getStoredReadyFileFingerprint(
    source: AppUpdateSource | null,
  ): Pick<StoredReadyFile, 'fileSize' | 'fileMtimeMs'> {
    const stored = this.getStoredReadyFile(source);
    return { fileSize: stored?.fileSize, fileMtimeMs: stored?.fileMtimeMs };
  }

  /**
   * 流式版，只留给 isReadyFileValid 的老记录兜底：那条路径事先不知道文件多大，
   * 64KB 分片读不会一次性吃下整份内存，慢但不把主线程整个按住。
   * 已知是 545MB 安装包的场景（下载完成、首次迁移）一律走 computeFileHashSync。
   */
  private async computeFileHash(filePath: string): Promise<string> {
    return await new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);

      stream.on('error', reject);
      stream.on('data', chunk => {
        hash.update(chunk);
      });
      stream.on('end', () => {
        resolve(hash.digest('hex'));
      });
    });
  }

  /**
   * 全量 sha256 用一次性整读，不要改成 computeFileHash 的流式读：
   * 545MB 顺序整读约 1.1s，而 createReadStream 的 64KB 分片会被杀软逐片扫描，
   * 同一文件实测要 58s —— 那 58s 就是 2026-10-10 启动卡死（event loop 冻结 17.5s）
   * 的直接来源。调用点只该有两个：下载完成后取权威 hash、老记录首次迁移补指纹。
   */
  private computeFileHashSync(filePath: string): string {
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(filePath));
    return hash.digest('hex');
  }

  private restoreStoredReadyState(): void {
    const sources: AppUpdateSource[] = [AppUpdateSource.Manual, AppUpdateSource.Auto];
    let restored = false;

    for (const source of sources) {
      const storedReadyFile = this.getStoredReadyFile(source);
      if (!storedReadyFile) {
        continue;
      }

      console.log(
        `[AppUpdate] restoring persisted ready file, source=${source}, version=${storedReadyFile.version}, filePath=${storedReadyFile.filePath}`,
      );

      if (this.compareVersions(storedReadyFile.version, this.resolveCurrentVersion()) <= 0) {
        console.log(
          `[AppUpdate] persisted ready file is not newer than current version, clearing it: source=${source}, storedVersion=${storedReadyFile.version}, currentVersion=${this.resolveCurrentVersion()}`,
        );
        // An attempted install whose version the app is now running means the
        // installer completed and relaunched us — surface it once in the UI.
        if (
          storedReadyFile.installAttempted === true &&
          this.compareVersions(storedReadyFile.version, this.resolveCurrentVersion()) === 0
        ) {
          console.log(
            `[AppUpdate] detected completed update to version ${storedReadyFile.version}`,
          );
          this.completedUpdateVersion = storedReadyFile.version;
        }
        this.clearStoredReadyFile(source);
        void this.pruneCachedInstallerFiles(source);
        continue;
      }

      // 「比当前版本新」只在**同一个安装周期内**才等于「有可用更新」。这份记录
      // 跨过一次卸载/覆盖安装时它只是上一个版本的垃圾：userData 不随卸载清理，
      // 于是 1.0.3 上下载的 1.0.4 在装回 1.0.1 后原封不动地存活下来，侧边栏摆出
      // 「更新已就绪 v1.0.4」和一颗绿色「重启完成更新」——而服务端按灰度给这个
      // 账号的是 1.0.3（「关于-检查更新」显示正确，是因为那条路走了服务端核对）。
      // 2026-10-20 线上案例。判据：下载当时跑的是哪个版本。
      const currentVersion = this.resolveCurrentVersion();
      if (storedReadyFile.downloadedFromVersion !== currentVersion) {
        console.warn(
          `[AppUpdate] persisted ready file belongs to another install cycle, discarding it: source=${source}, storedVersion=${storedReadyFile.version}, downloadedFromVersion=${storedReadyFile.downloadedFromVersion ?? 'none'}, currentVersion=${currentVersion}`,
        );
        this.clearStoredReadyFile(source);
        void this.cleanupReadyFile(storedReadyFile.filePath);
        void this.pruneCachedInstallerFiles(source);
        continue;
      }

      // 上一次确实拉起过安装器、应用也重启了，但版本一步没动 —— 安装器没有为本产品
      // 产生任何效果（装的是别的渠道的包、被静默拒绝、装到一半被杀）。旧逻辑在这里
      // 原样退回 Ready、UI 继续摆「上次更新未完成，请重新安装」，于是每次启动都重试
      // 一次、永远升不上去（2026-10-20 线上：生产包装上了 NextWork-Test 包）。
      // 给一次重试机会；到顶就判定这次更新无效，清干净并报错，让循环停下来。
      if (storedReadyFile.installAttempted === true) {
        const attemptCount = storedReadyFile.installAttemptCount ?? 1;
        if (attemptCount >= APP_UPDATE_INSTALL_ATTEMPT_LIMIT) {
          console.warn(
            `[AppUpdate] install attempts never changed the running version, declaring the cached update ineffective: source=${source}, storedVersion=${storedReadyFile.version}, currentVersion=${currentVersion}, attempts=${attemptCount}`,
          );
          this.clearStoredReadyFile(source);
          // 2026-11-20 mac 更新事故的补课：判定「更新无效」时不再删掉已下载的
          // 安装包（613MB 重下只是浪费——文件本身是完好的，hash/指纹校验都过）。
          // 只清状态记录；包留在缓存里。无效判定的 Error 状态会引导用户走手动
          // 安装（openIneffectiveUpdateForManualInstall 已把它交给 Finder），
          // 下一次 resolveMatchingReadyFile 发现版本匹配且文件完好时可复用。
          // 缓存目录仍有 pruneCachedInstallerFiles 兜底清旧文件，不会无限堆积。
          const manualInstallAvailable = this.isExpectedReadyInstallerPath(storedReadyFile.filePath);
          this.setState({
            status: AppUpdateStatus.Error,
            source,
            info: storedReadyFile.info ?? this.createStoredReadyInfo(storedReadyFile.version),
            progress: null,
            readyFilePath: null,
            readyFileHash: null,
            errorMessage: APP_UPDATE_INSTALL_NO_EFFECT_ERROR,
          });
          if (manualInstallAvailable) {
            // 自动安装连败两次说明这条链路在这台机器上不可用（mac：孤儿 helper
            // 被 SIGKILL；win：UAC/占用/杀软拦截）。用户此时唯一的出路是手动
            // 安装——直接把已下载的包交给 Finder，拖一下就完成。这次事故现场
            // 最终是同事手工换包解决的，产品应该自己做这件事。
            void this.openIneffectiveUpdateForManualInstall(storedReadyFile.filePath);
          } else {
            void this.cleanupReadyFile(storedReadyFile.filePath);
          }
          continue;
        }
        console.log(
          `[AppUpdate] previous install attempt left the running version unchanged, allowing one more try: source=${source}, storedVersion=${storedReadyFile.version}, currentVersion=${currentVersion}, attempts=${attemptCount}`,
        );
      }

      if (!this.isTrustedWindowsReadyInstallerInfo(
        storedReadyFile.info,
        storedReadyFile.windowsInstallerUrlPolicyReceipt,
      )) {
        this.clearStoredReadyFile(source);
        void this.cleanupReadyFile(storedReadyFile.filePath);
        void this.pruneCachedInstallerFiles(source);
        continue;
      }

      let stat: fs.Stats;
      try {
        if (!this.isExpectedReadyInstallerPath(storedReadyFile.filePath)) {
          console.warn(
            `[AppUpdate] persisted ready file is outside the managed update cache: ${storedReadyFile.filePath}`,
          );
          this.clearStoredReadyFile(source);
          void this.cleanupReadyFile(storedReadyFile.filePath);
          continue;
        }
        stat = fs.lstatSync(storedReadyFile.filePath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0) {
          console.warn(
            `[AppUpdate] persisted ready file is missing or empty during startup restore: ${storedReadyFile.filePath}`,
          );
          this.clearStoredReadyFile(source);
          void this.pruneCachedInstallerFiles(source);
          continue;
        }
      } catch {
        console.warn(
          `[AppUpdate] persisted ready file stat failed during startup restore: ${storedReadyFile.filePath}`,
        );
        this.clearStoredReadyFile(source);
        void this.pruneCachedInstallerFiles(source);
        continue;
      }

      // 这里原来同步重算整包 sha256。545MB 的安装包在构造函数里读一遍，
      // 热缓存要 1.1s、冷缓存 58s，是 2026-10-10 启动卡死（主线程冻结 17.5s）的根因。
      // fileHash 本就是下载后从这一个本地文件算的，size+mtime 没变即可认定文件未动。
      // 老记录缺指纹：就地回填，之后每次校验都走指纹短路。
      if (typeof storedReadyFile.fileSize === 'number'
        && typeof storedReadyFile.fileMtimeMs === 'number') {
        if (storedReadyFile.fileSize !== stat.size
          || storedReadyFile.fileMtimeMs !== stat.mtimeMs) {
          console.warn(
            `[AppUpdate] persisted ready file fingerprint mismatch during startup restore: source=${source}, path=${storedReadyFile.filePath}, expectedSize=${storedReadyFile.fileSize}, actualSize=${stat.size}, expectedMtimeMs=${storedReadyFile.fileMtimeMs}, actualMtimeMs=${stat.mtimeMs}`,
          );
          this.clearStoredReadyFile(source);
          void this.cleanupReadyFile(storedReadyFile.filePath);
          void this.pruneCachedInstallerFiles(source);
          continue;
        }
      } else {
        // 老记录没有指纹，必须真核一次内容才能补上（不能拿当前 size+mtime 回填，
        // 那是自我认证）。用同步整读，只因它比流式快几十倍，且只在升级后第一次
        // 启动发生一次，过后永久走指纹短路。
        try {
          const actualHash = this.computeFileHashSync(storedReadyFile.filePath);
          if (actualHash !== storedReadyFile.fileHash) {
            console.warn(
              `[AppUpdate] persisted ready file hash mismatch during startup restore: source=${source}, path=${storedReadyFile.filePath}, expectedHash=${storedReadyFile.fileHash}, actualHash=${actualHash}`,
            );
            this.clearStoredReadyFile(source);
            void this.cleanupReadyFile(storedReadyFile.filePath);
            void this.pruneCachedInstallerFiles(source);
            continue;
          }
        } catch (error) {
          console.warn(
            `[AppUpdate] persisted ready file hash failed during startup restore: source=${source}, path=${storedReadyFile.filePath}`,
            error,
          );
          this.clearStoredReadyFile(source);
          void this.pruneCachedInstallerFiles(source);
          continue;
        }
        storedReadyFile.fileSize = stat.size;
        storedReadyFile.fileMtimeMs = stat.mtimeMs;
        this.setStoredReadyFile(storedReadyFile, source);
      }

      this.state = {
        status: AppUpdateStatus.Ready,
        source,
        info: storedReadyFile.info ?? this.createStoredReadyInfo(storedReadyFile.version),
        progress: null,
        readyFilePath: storedReadyFile.filePath,
        readyFileHash: storedReadyFile.fileHash,
        errorMessage: null,
        installIncomplete: storedReadyFile.installAttempted === true,
      };
      this.bindReadyWindowsInstallerTrust(storedReadyFile);
      void this.pruneCachedInstallerFiles(source, [storedReadyFile.filePath]);
      console.log(
        `[AppUpdate] restored ready update into runtime state, source=${source}, version=${this.state.info?.latestVersion ?? 'none'}, filePath=${this.state.readyFilePath ?? 'none'}`,
      );
      restored = true;
      break;
    }

    if (!restored) {
      console.log('[AppUpdate] no persisted ready file found during startup restore');
      void this.pruneCachedInstallerFiles(AppUpdateSource.Manual);
      void this.pruneCachedInstallerFiles(AppUpdateSource.Auto);
    }
  }

  private createStoredReadyInfo(version: string): AppUpdateInfo {
    return {
      latestVersion: version,
      date: '',
      changeLog: {
        zh: { title: '', content: [] },
        en: { title: '', content: [] },
      },
      url: '',
    };
  }

  private bindReadyWindowsInstallerTrust(record: StoredReadyFile): void {
    const receipt = record.windowsInstallerUrlPolicyReceipt;
    if (process.platform !== 'win32' || !receipt) {
      this.readyWindowsInstallerTrust = null;
      return;
    }
    this.readyWindowsInstallerTrust = {
      version: record.version,
      filePath: record.filePath,
      fileHash: record.fileHash,
      receipt,
    };
  }

  private getReadyWindowsInstallerReceipt(candidate: {
    version: string;
    filePath: string;
    fileHash: string;
    source: AppUpdateSource | null;
  }): WindowsInstallerUrlPolicyReceipt | undefined {
    const matches = (record: ReadyWindowsInstallerTrust | StoredReadyFile | null) =>
      record?.version === candidate.version
      && record.filePath === candidate.filePath
      && record.fileHash === candidate.fileHash;

    if (matches(this.readyWindowsInstallerTrust)) {
      return this.readyWindowsInstallerTrust?.receipt;
    }

    const stored = this.getStoredReadyFile(candidate.source);
    if (matches(stored)) {
      return stored?.windowsInstallerUrlPolicyReceipt;
    }
    return undefined;
  }

  private isTrustedWindowsReadyInstallerInfo(
    info?: AppUpdateInfo,
    receipt?: WindowsInstallerUrlPolicyReceipt,
  ): boolean {
    if (process.platform !== 'win32') {
      return true;
    }

    // 已经下好的缓存包也要过渠道闸：记录是上一轮写下的，那时可能还没有这道校验，
    // 或者当时的环境身份是错的（2026-10-20 线上那台就把 NextWork-Test 包缓存在
    // 生产包的 updates 目录里）。这里返回 false 会让调用方把记录和文件一起清掉。
    const cachedUrl = info?.url?.trim() ?? '';
    if (isForeignChannelWindowsInstallerUrl(cachedUrl, APP_PROFILE)) {
      console.error(
        `[AppUpdate] rejected cached Windows installer from another channel, url=${formatUpdateUrlForLog(cachedUrl)}, appProfile=${APP_PROFILE}`,
      );
      return false;
    }

    const result = validateWindowsInstallerUrl(cachedUrl);
    if ('reason' in result) {
      console.error(
        `[AppUpdate] rejected cached Windows installer source, reason=${result.reason}`,
      );
      return false;
    }

    const receiptTrusted =
      receipt?.policyVersion === WINDOWS_INSTALLER_URL_POLICY_VERSION
      && receipt.inputOrigin === result.url.origin
      && receipt.finalOrigin === result.url.origin
      && isSecureWindowsInstallerOrigin(receipt.inputOrigin)
      && isSecureWindowsInstallerOrigin(receipt.finalOrigin);
    if (!receiptTrusted) {
      console.error('[AppUpdate] rejected cached Windows installer source, reason=receipt-invalid');
    }
    return receiptTrusted;
  }

  private getReadyFileStoreKey(source: AppUpdateSource | null): string {
    return `${APP_UPDATE_READY_FILE_KEY_PREFIX}:${source ?? 'unknown'}`;
  }

  private getStoredReadyFile(source: AppUpdateSource | null): StoredReadyFile | null {
    try {
      const key = this.getReadyFileStoreKey(source);
      const value = this.store.get<StoredReadyFile>(key);
      // [2026-11-11 W1-5 消歧] 「记录不存在」与「记录损坏」是两回事：前者是常态
      // （首次检查、或上次流程正常清除），后者才值得怀疑写入路径。1111 诊断包里
      // 六天日志每轮都打 "missing required fields"，风险调研证实那大概率只是
      // 「无记录」走了同一分支——不消歧的话下次真损坏会被当成常态淹没。
      if (value === undefined) {
        console.log(`[AppUpdate] no persisted ready file record for source=${source ?? 'unknown'}`);
        return null;
      }
      if (!value?.version || !value.filePath || !value.fileHash) {
        console.log('[AppUpdate] persisted ready file record is missing required fields');
        return null;
      }
      console.log(
        `[AppUpdate] loaded persisted ready file record, source=${source ?? 'unknown'}, version=${value.version}, filePath=${value.filePath}`,
      );
      return value;
    } catch (error) {
      console.warn('[AppUpdate] failed to read stored ready file:', error);
      return null;
    }
  }

  /**
   * `source` 默认取当前运行态，但 restoreStoredReadyState 回填指纹时 state 还没建立，
   * 必须显式传它正在遍历的那个 source，否则会写到 `:unknown` 键上。
   */
  private setStoredReadyFile(
    value: StoredReadyFile,
    source: AppUpdateSource | null = this.state.source ?? AppUpdateSource.Auto,
  ): void {
    try {
      const resolvedSource = source ?? AppUpdateSource.Auto;
      this.store.set(this.getReadyFileStoreKey(resolvedSource), value);
      console.log(
        `[AppUpdate] persisted ready file record, source=${resolvedSource}, version=${value.version}, filePath=${value.filePath}`,
      );
    } catch (error) {
      console.warn('[AppUpdate] failed to persist ready file:', error);
    }
  }

  private clearStoredReadyFile(source: AppUpdateSource | null): void {
    if (source == null) {
      return;
    }
    try {
      this.store.delete(this.getReadyFileStoreKey(source));
      console.log(`[AppUpdate] cleared persisted ready file record for source=${source}`);
    } catch (error) {
      console.warn('[AppUpdate] failed to clear stored ready file:', error);
    }
  }
}
