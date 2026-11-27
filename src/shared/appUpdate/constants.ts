export const AppUpdateStatus = {
  Idle: 'idle',
  Checking: 'checking',
  Available: 'available',
  Downloading: 'downloading',
  Ready: 'ready',
  Installing: 'installing',
  Error: 'error',
} as const;

export type AppUpdateStatus = typeof AppUpdateStatus[keyof typeof AppUpdateStatus];

export const AppUpdateSource = {
  Auto: 'auto',
  Manual: 'manual',
} as const;

export type AppUpdateSource = typeof AppUpdateSource[keyof typeof AppUpdateSource];

export const AppUpdateIpc = {
  GetState: 'appUpdate:getState',
  CheckNow: 'appUpdate:checkNow',
  RetryDownload: 'appUpdate:retryDownload',
  InstallReady: 'appUpdate:installReady',
  StateChanged: 'appUpdate:stateChanged',
  GetCompletedUpdate: 'appUpdate:getCompletedUpdate',
  GetActiveWorkloads: 'appUpdate:getActiveWorkloads',
} as const;

/**
 * Marker stored in AppUpdateRuntimeState.errorMessage when the user declined
 * the Windows UAC elevation prompt for a silent install. The OS-provided
 * exception text is localized, so this stable token is what crosses the IPC
 * boundary; the renderer maps it to a translated message.
 */
export const APP_UPDATE_ELEVATION_DECLINED_ERROR = 'update-elevation-declined';

/**
 * Stable marker returned when a Windows installer URL fails the HTTPS
 * transport, credential, port, or extension policy.
 */
export const APP_UPDATE_URL_UNTRUSTED_ERROR = 'update-url-untrusted';

/** Stable marker returned when cached installer bytes fail hash validation. */
export const APP_UPDATE_FILE_INVALID_ERROR = 'update-file-invalid';

/** Stable marker returned when a download stalls with no data received. */
export const APP_UPDATE_DOWNLOAD_TIMEOUT_ERROR = 'update-download-timeout';

/** Stable marker returned when a download is started while one is running. */
export const APP_UPDATE_DOWNLOAD_BUSY_ERROR = 'update-download-busy';

/**
 * Stable marker followed by ": <url>" when the download URL cannot be parsed.
 * The URL is preserved verbatim (path/identifier, not localized).
 */
export const APP_UPDATE_DOWNLOAD_URL_INVALID_ERROR = 'update-download-url-invalid';

/**
 * Stable marker followed by ": <status>" when the server returns a non-2xx
 * status. The status code is preserved verbatim.
 */
export const APP_UPDATE_DOWNLOAD_HTTP_ERROR = 'update-download-http';

/** Stable marker returned when the response body is missing. */
export const APP_UPDATE_DOWNLOAD_NO_BODY_ERROR = 'update-download-no-body';

/** Stable marker returned when the downloaded file has zero bytes. */
export const APP_UPDATE_DOWNLOAD_EMPTY_ERROR = 'update-download-empty';

/**
 * Stable marker followed by ": <expected>/<received>" (byte counts) when the
 * download is truncated. Numbers are preserved verbatim.
 */
export const APP_UPDATE_DOWNLOAD_INCOMPLETE_ERROR = 'update-download-incomplete';

/** Stable marker returned when the user cancels a download. */
export const APP_UPDATE_DOWNLOAD_CANCELLED_ERROR = 'update-download-cancelled';

/** Stable marker used as the generic download failure fallback. */
export const APP_UPDATE_DOWNLOAD_FAILED_ERROR = 'update-download-failed';

/**
 * Stable marker followed by ": <code>" when the update download cannot read or
 * write a local file because the OS refused it (EACCES / EPERM / ENOSPC /
 * ENOENT / EMFILE …). The code is preserved verbatim.
 */
export const APP_UPDATE_DOWNLOAD_FILE_ERROR = 'update-download-file';

/** Stable marker returned when the downloaded installer file is empty. */
export const APP_UPDATE_INSTALL_EMPTY_ERROR = 'update-install-empty';

/** Stable marker returned when the downloaded installer file is missing. */
export const APP_UPDATE_INSTALL_NOT_FOUND_ERROR = 'update-install-not-found';

/** Stable marker returned on an unsupported install platform. */
export const APP_UPDATE_INSTALL_UNSUPPORTED_PLATFORM_ERROR = 'update-install-unsupported-platform';

/** Stable marker returned when the mounted app lacks CFBundleShortVersionString. */
export const APP_UPDATE_INSTALL_MISSING_VERSION_ERROR = 'update-install-missing-version';

/**
 * Stable marker followed by ": <expected>/<actual>" when the mounted app
 * version does not match the update API.
 */
export const APP_UPDATE_INSTALL_VERSION_MISMATCH_ERROR = 'update-install-version-mismatch';

/** Stable marker returned when the mounted app lacks CFBundleIdentifier. */
export const APP_UPDATE_INSTALL_MISSING_BUNDLE_ID_ERROR = 'update-install-missing-bundle-id';

/**
 * Stable marker followed by ": <expected>/<actual>" when the mounted app
 * bundleId does not match.
 */
export const APP_UPDATE_INSTALL_BUNDLE_ID_MISMATCH_ERROR = 'update-install-bundle-id-mismatch';

/** Stable marker returned when the mounted app lacks CFBundleExecutable. */
export const APP_UPDATE_INSTALL_MISSING_EXECUTABLE_ERROR = 'update-install-missing-executable';

/**
 * Stable marker followed by ": <app path>" when replacing the existing app is
 * refused because its bundle metadata cannot be read.
 */
export const APP_UPDATE_INSTALL_REFUSE_NO_METADATA_ERROR = 'update-install-refuse-no-metadata';

/**
 * Stable marker followed by ": <app path> (<bundleId>)" when replacing the
 * existing app is refused because the bundleId is not owned by this app.
 */
export const APP_UPDATE_INSTALL_REFUSE_NOT_OWNED_ERROR = 'update-install-refuse-not-owned';

/**
 * Stable marker followed by ": <backup path>" when the swap install could not
 * restore the current version and the previous version was left stranded.
 */
export const APP_UPDATE_INSTALL_SWAP_STRANDED_ERROR = 'update-install-swap-stranded';

/**
 * Stable marker followed by ": <reason>" when the privileged swap install
 * fails on permissions.
 */
export const APP_UPDATE_INSTALL_PERMS_ERROR = 'update-install-perms';

/** Stable marker returned when the DMG volume fails to mount. */
export const APP_UPDATE_INSTALL_MOUNT_FAILED_ERROR = 'update-install-mount-failed';

/** Stable marker returned when the mounted DMG contains no .app bundle. */
export const APP_UPDATE_INSTALL_NO_APP_BUNDLE_ERROR = 'update-install-no-app-bundle';

/**
 * Stable marker followed by ": <expected>/<actual>" when the mounted app
 * executable architecture does not match.
 */
export const APP_UPDATE_INSTALL_ARCH_MISMATCH_ERROR = 'update-install-arch-mismatch';

/**
 * Stable marker followed by ": <stderr text>" when reading bundle metadata
 * via plutil fails. The OS stderr text is preserved verbatim.
 */
export const APP_UPDATE_INSTALL_METADATA_READ_ERROR = 'update-install-metadata-read';

/**
 * Stable marker followed by ": <OS error text>" when a macOS install helper
 * command (hdiutil/osascript) fails. The OS error text is preserved verbatim.
 */
export const APP_UPDATE_INSTALL_CMD_FAILED_ERROR = 'update-install-cmd-failed';

/**
 * Stable marker followed by ": <OS error text>" when the Windows installer
 * cannot be launched at all. The OS error text is preserved verbatim.
 */
export const APP_UPDATE_INSTALL_LAUNCH_FAILED_ERROR = 'update-install-launch-failed';

/** Stable marker used as the generic install failure fallback. */
export const APP_UPDATE_INSTALL_FAILED_ERROR = 'update-install-failed';

/** Stable marker followed by ": <code>" for a local file system failure while installing. */
export const APP_UPDATE_INSTALL_FILE_ERROR = 'update-install-file';

/** Stable marker returned when install is requested in a non-Ready state. */
export const APP_UPDATE_INSTALL_NOT_READY_ERROR = 'update-install-not-ready';

/**
 * Marker followed by ": <url>" when the update API offers a Windows installer
 * that does not belong to this build's release channel — e.g. a production
 * build being handed `nextwork-test/NextWork-Test-Setup-*.exe`. The URL is
 * preserved verbatim (path/identifier, not localized).
 */
export const APP_UPDATE_URL_CHANNEL_MISMATCH_ERROR = 'update-url-channel-mismatch';

/**
 * Marker returned when an install was launched, the app restarted, and the
 * running version STILL had not changed — so the installer never took effect
 * for this product (silently declined, or it installed another channel's
 * build). Emitted once the retry budget is spent so the flow stops and says so,
 * instead of restoring a Ready state that re-prompts the user forever.
 */
export const APP_UPDATE_INSTALL_NO_EFFECT_ERROR = 'update-install-no-effect';

/** Stable marker used as the generic update-check failure fallback. */
export const APP_UPDATE_CHECK_FAILED_ERROR = 'update-check-failed';

/**
 * Stable marker followed by ": <status>" when the update-check endpoint
 * returns a non-2xx status.
 */
export const APP_UPDATE_CHECK_HTTP_ERROR = 'update-check-http';

/**
 * Stable marker followed by ": <code>" when the update-check endpoint returns
 * a failure payload.
 */
export const APP_UPDATE_CHECK_CODE_ERROR = 'update-check-code';

/**
 * Marker followed by ": <detail>" — dynamic part appended after the marker so
 * the renderer can localize the prefix while keeping identifiers (URLs, paths,
 * codes, byte counts) verbatim.
 */
export const APP_UPDATE_MARKER_DETAIL_SEPARATOR = ': ';

export interface ChangeLogEntry {
  title: string;
  content: string[];
}

export interface AppUpdateDownloadProgress {
  received: number;
  total: number | undefined;
  percent: number | undefined;
  speed: number | undefined;
}

export interface AppUpdateInfo {
  latestVersion: string;
  date: string;
  changeLog: { zh: ChangeLogEntry; en: ChangeLogEntry };
  url: string;
}

export interface AppUpdateRuntimeState {
  status: AppUpdateStatus;
  source: AppUpdateSource | null;
  info: AppUpdateInfo | null;
  progress: AppUpdateDownloadProgress | null;
  readyFilePath: string | null;
  readyFileHash: string | null;
  errorMessage: string | null;
  /** True when a previous install attempt quit the app but never completed. */
  installIncomplete?: boolean;
}

export interface AppUpdateCheckResult {
  success: boolean;
  state: AppUpdateRuntimeState;
  updateFound: boolean;
  error?: string;
}

/**
 * Whether the runtime still has work that installing an update would cut
 * short: an agent turn streaming in any session (IM-driven ones included) or a
 * scheduled task run in progress.
 */
export interface AppUpdateActiveWorkloads {
  hasActiveWorkloads: boolean;
}

export const APP_UPDATE_POLL_INTERVAL_MS = 2 * 60 * 60 * 1000;
export const APP_UPDATE_HEARTBEAT_INTERVAL_MS = 30 * 60 * 1000;

/**
 * How many launched installs may leave the running version unchanged before the
 * cached update is declared ineffective and discarded. One retry covers the
 * benign cases (the user dismissed UAC, the installer was killed mid-flight);
 * anything beyond that means the installer is not doing anything for this
 * product and re-offering it only traps the user in a loop.
 */
export const APP_UPDATE_INSTALL_ATTEMPT_LIMIT = 2;

/**
 * True when the update URL points at a download landing page that the user
 * must visit in a browser, rather than a direct installer file the app can
 * download and run itself.
 */
export function isManualDownloadUrl(url: string): boolean {
  return url.includes('#') || url.endsWith('/download-list');
}
