import {
  APP_UPDATE_CHECK_CODE_ERROR,
  APP_UPDATE_CHECK_FAILED_ERROR,
  APP_UPDATE_CHECK_HTTP_ERROR,
  APP_UPDATE_DOWNLOAD_BUSY_ERROR,
  APP_UPDATE_DOWNLOAD_CANCELLED_ERROR,
  APP_UPDATE_DOWNLOAD_EMPTY_ERROR,
  APP_UPDATE_DOWNLOAD_FAILED_ERROR,
  APP_UPDATE_DOWNLOAD_FILE_ERROR,
  APP_UPDATE_DOWNLOAD_HTTP_ERROR,
  APP_UPDATE_DOWNLOAD_INCOMPLETE_ERROR,
  APP_UPDATE_DOWNLOAD_NO_BODY_ERROR,
  APP_UPDATE_DOWNLOAD_TIMEOUT_ERROR,
  APP_UPDATE_DOWNLOAD_URL_INVALID_ERROR,
  APP_UPDATE_ELEVATION_DECLINED_ERROR,
  APP_UPDATE_FILE_INVALID_ERROR,
  APP_UPDATE_INSTALL_ARCH_MISMATCH_ERROR,
  APP_UPDATE_INSTALL_BUNDLE_ID_MISMATCH_ERROR,
  APP_UPDATE_INSTALL_CMD_FAILED_ERROR,
  APP_UPDATE_INSTALL_EMPTY_ERROR,
  APP_UPDATE_INSTALL_FAILED_ERROR,
  APP_UPDATE_INSTALL_FILE_ERROR,
  APP_UPDATE_INSTALL_LAUNCH_FAILED_ERROR,
  APP_UPDATE_INSTALL_METADATA_READ_ERROR,
  APP_UPDATE_INSTALL_MISSING_BUNDLE_ID_ERROR,
  APP_UPDATE_INSTALL_MISSING_EXECUTABLE_ERROR,
  APP_UPDATE_INSTALL_MISSING_VERSION_ERROR,
  APP_UPDATE_INSTALL_MOUNT_FAILED_ERROR,
  APP_UPDATE_INSTALL_NO_APP_BUNDLE_ERROR,
  APP_UPDATE_INSTALL_NO_EFFECT_ERROR,
  APP_UPDATE_INSTALL_NOT_FOUND_ERROR,
  APP_UPDATE_INSTALL_NOT_READY_ERROR,
  APP_UPDATE_INSTALL_PERMS_ERROR,
  APP_UPDATE_INSTALL_REFUSE_NO_METADATA_ERROR,
  APP_UPDATE_INSTALL_REFUSE_NOT_OWNED_ERROR,
  APP_UPDATE_INSTALL_SWAP_STRANDED_ERROR,
  APP_UPDATE_INSTALL_UNSUPPORTED_PLATFORM_ERROR,
  APP_UPDATE_INSTALL_VERSION_MISMATCH_ERROR,
  APP_UPDATE_MARKER_DETAIL_SEPARATOR,
  APP_UPDATE_URL_CHANNEL_MISMATCH_ERROR,
  APP_UPDATE_URL_UNTRUSTED_ERROR,
} from '../../../shared/appUpdate/constants';
import { i18nService } from '../../services/i18n';

/** Marker → i18n key. Markers may be followed by ": <detail>" (kept verbatim). */
export const MARKER_I18N_KEYS: ReadonlyArray<readonly [string, string, boolean]> = [
  // [marker, i18nKey, hasDetail]
  [APP_UPDATE_ELEVATION_DECLINED_ERROR, 'updateElevationDeclined', false],
  [APP_UPDATE_URL_UNTRUSTED_ERROR, 'updateUrlUntrusted', false],
  [APP_UPDATE_URL_CHANNEL_MISMATCH_ERROR, 'updateUrlChannelMismatch', true],
  [APP_UPDATE_FILE_INVALID_ERROR, 'updateFileInvalid', false],
  [APP_UPDATE_DOWNLOAD_TIMEOUT_ERROR, 'updateDownloadTimeout', false],
  [APP_UPDATE_DOWNLOAD_BUSY_ERROR, 'updateDownloadBusy', false],
  [APP_UPDATE_DOWNLOAD_URL_INVALID_ERROR, 'updateDownloadUrlInvalid', true],
  [APP_UPDATE_DOWNLOAD_HTTP_ERROR, 'updateDownloadHttpError', true],
  [APP_UPDATE_DOWNLOAD_NO_BODY_ERROR, 'updateDownloadNoBody', false],
  [APP_UPDATE_DOWNLOAD_EMPTY_ERROR, 'updateDownloadEmpty', false],
  [APP_UPDATE_DOWNLOAD_INCOMPLETE_ERROR, 'updateDownloadIncomplete', true],
  [APP_UPDATE_DOWNLOAD_CANCELLED_ERROR, 'updateDownloadCancelled', false],
  [APP_UPDATE_DOWNLOAD_FAILED_ERROR, 'updateDownloadFailed', false],
  [APP_UPDATE_DOWNLOAD_FILE_ERROR, 'updateDownloadFileGeneric', true],
  [APP_UPDATE_INSTALL_EMPTY_ERROR, 'updateInstallEmpty', false],
  [APP_UPDATE_INSTALL_NOT_FOUND_ERROR, 'updateInstallNotFound', false],
  [APP_UPDATE_INSTALL_UNSUPPORTED_PLATFORM_ERROR, 'updateInstallUnsupportedPlatform', false],
  [APP_UPDATE_INSTALL_MISSING_VERSION_ERROR, 'updateInstallMissingVersion', false],
  [APP_UPDATE_INSTALL_VERSION_MISMATCH_ERROR, 'updateInstallVersionMismatch', true],
  [APP_UPDATE_INSTALL_MISSING_BUNDLE_ID_ERROR, 'updateInstallMissingBundleId', false],
  [APP_UPDATE_INSTALL_BUNDLE_ID_MISMATCH_ERROR, 'updateInstallBundleIdMismatch', true],
  [APP_UPDATE_INSTALL_MISSING_EXECUTABLE_ERROR, 'updateInstallMissingExecutable', false],
  [APP_UPDATE_INSTALL_REFUSE_NO_METADATA_ERROR, 'updateInstallRefuseNoMetadata', true],
  [APP_UPDATE_INSTALL_REFUSE_NOT_OWNED_ERROR, 'updateInstallRefuseNotOwned', true],
  [APP_UPDATE_INSTALL_SWAP_STRANDED_ERROR, 'updateInstallSwapStranded', true],
  [APP_UPDATE_INSTALL_PERMS_ERROR, 'updateInstallPerms', true],
  [APP_UPDATE_INSTALL_MOUNT_FAILED_ERROR, 'updateInstallMountFailed', false],
  [APP_UPDATE_INSTALL_NO_APP_BUNDLE_ERROR, 'updateInstallNoAppBundle', false],
  [APP_UPDATE_INSTALL_ARCH_MISMATCH_ERROR, 'updateInstallArchMismatch', true],
  [APP_UPDATE_INSTALL_METADATA_READ_ERROR, 'updateInstallMetadataRead', true],
  [APP_UPDATE_INSTALL_CMD_FAILED_ERROR, 'updateInstallCmdFailed', true],
  [APP_UPDATE_INSTALL_LAUNCH_FAILED_ERROR, 'updateInstallLaunchFailed', true],
  [APP_UPDATE_INSTALL_NOT_READY_ERROR, 'updateInstallNotReady', false],
  [APP_UPDATE_INSTALL_NO_EFFECT_ERROR, 'updateInstallNoEffect', false],
  [APP_UPDATE_INSTALL_FAILED_ERROR, 'updateInstallFailed', false],
  [APP_UPDATE_INSTALL_FILE_ERROR, 'updateInstallFileGeneric', true],
  [APP_UPDATE_CHECK_FAILED_ERROR, 'updateCheckFailed', false],
  [APP_UPDATE_CHECK_HTTP_ERROR, 'updateCheckHttpError', true],
  [APP_UPDATE_CHECK_CODE_ERROR, 'updateCheckCodeError', true],
];

/**
 * Known OS-level error texts mapped to localized text. Windows elevates
 * "Access is denied." / "The operation was canceled by the user." from the
 * spawned installer/AppleScript processes.
 */
const OS_ERROR_OVERRIDES: Readonly<Record<string, string>> = {
  'Access is denied.': 'updateOsAccessDenied',
  'The operation was canceled by the user.': 'updateOsCancelledByUser',
};

/**
 * Node.js file-system error codes (the `code` on errors thrown by `fs`) mapped
 * to the suffix of a specific localized message. The main process folds such an
 * error into "<marker>: <code>" because the code is locale-independent, unlike
 * the English message ("EACCES: permission denied, open '…'"). The final key is
 * `updateDownload<FileSuffix>` or `updateInstall<FileSuffix>` depending on the
 * stage; a code missing here falls back to the stage's generic file-error text.
 */
const FS_CODE_KEY_SUFFIXES: Readonly<Record<string, string>> = {
  EACCES: 'FilePermissionDenied',
  EPERM: 'FilePermissionDenied',
  EROFS: 'FilePermissionDenied',
  ENOSPC: 'FileNoSpace',
  EDQUOT: 'FileNoSpace',
  ENOENT: 'FileNotFound',
  ENOTDIR: 'FileNotFound',
  EBUSY: 'FileBusy',
  ETXTBSY: 'FileBusy',
  EMFILE: 'FileBusy',
  ENFILE: 'FileBusy',
};

const FS_CODE_GENERIC_SUFFIX = 'FileGeneric';

/** i18n key prefix of each file-error marker, i.e. which stage failed. */
const FS_ERROR_STAGE_PREFIXES: Readonly<Record<string, string>> = {
  [APP_UPDATE_DOWNLOAD_FILE_ERROR]: 'updateDownload',
  [APP_UPDATE_INSTALL_FILE_ERROR]: 'updateInstall',
};

/** Returns a localized message when `marker` is a file-error marker, else null. */
const formatAppUpdateFileError = (marker: string, code: string): string | null => {
  const stagePrefix = FS_ERROR_STAGE_PREFIXES[marker];
  if (!stagePrefix) return null;
  const suffix = FS_CODE_KEY_SUFFIXES[code] ?? FS_CODE_GENERIC_SUFFIX;
  const i18nKey = `${stagePrefix}${suffix}`;
  return i18nService.t(i18nKey).replace('{detail}', code);
};

/**
 * Chromium network error codes (net::ERR_*) mapped to localized text. The
 * update check/download failures surface these verbatim (e.g. when the
 * machine is offline), and without this map users would see the raw code.
 */
const NET_ERROR_I18N_KEYS: Readonly<Record<string, string>> = {
  'net::ERR_NAME_NOT_RESOLVED': 'updateNetNameNotResolved',
  'net::ERR_INTERNET_DISCONNECTED': 'updateNetDisconnected',
  'net::ERR_CONNECTION_TIMED_OUT': 'updateNetTimedOut',
  'net::ERR_TIMED_OUT': 'updateNetTimedOut',
  'net::ERR_CONNECTION_REFUSED': 'updateNetConnectionRefused',
  'net::ERR_CONNECTION_RESET': 'updateNetConnectionReset',
  'net::ERR_CONNECTION_CLOSED': 'updateNetConnectionReset',
  'net::ERR_NETWORK_CHANGED': 'updateNetConnectionReset',
  'net::ERR_PROXY_CONNECTION_FAILED': 'updateNetProxyFailed',
};

const NET_ERROR_PREFIX = 'net::ERR_';

/**
 * Maps stable main-process error markers to localized text. Markers carrying
 * a dynamic tail ("<marker>: <detail>") localize the prefix while keeping the
 * detail (URLs, paths, codes, byte counts) verbatim. net::ERR_* network
 * failures are localized too (unknown codes keep the raw code as the
 * {detail} of a generic message).
 *
 * 文件错误 marker 的 detail 是 Node fs 的 errno，按 code 给出更具体的文案。
 *
 * 其它一切未识别的消息（Node/OS 的英文原始报错）一律不原样显示，兜底成
 * 「更新失败」通用句——界面默认中文。原始报错仍留在主进程日志里可查。
 */
export const formatAppUpdateError = (message: string): string => {
  if (typeof message !== 'string' || message.length === 0) {
    return message;
  }

  const osOverrideKey = OS_ERROR_OVERRIDES[message];
  if (osOverrideKey) {
    return i18nService.t(osOverrideKey);
  }

  const netErrorKey = NET_ERROR_I18N_KEYS[message];
  if (netErrorKey) {
    return i18nService.t(netErrorKey);
  }
  if (message.startsWith(NET_ERROR_PREFIX)) {
    return i18nService.t('updateNetErrorGeneric').replace('{detail}', message);
  }

  for (const [marker, i18nKey, hasDetail] of MARKER_I18N_KEYS) {
    if (message === marker) {
      return i18nService.t(i18nKey);
    }
    if (hasDetail && message.startsWith(`${marker}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}`)) {
      const detail = message.slice(marker.length + APP_UPDATE_MARKER_DETAIL_SEPARATOR.length);
      return formatAppUpdateFileError(marker, detail) ?? i18nService.t(i18nKey).replace('{detail}', detail);
    }
  }

  // Anything unrecognized (raw OS/Node texts, unexpected system strings) is
  // never shown verbatim: the UI stays Chinese by default, and the raw text
  // remains in the main-process log for diagnosis.
  return i18nService.t('updateErrorGeneric');
};
