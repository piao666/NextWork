import {
  APP_UPDATE_CHECK_CODE_ERROR,
  APP_UPDATE_CHECK_FAILED_ERROR,
  APP_UPDATE_CHECK_HTTP_ERROR,
  APP_UPDATE_DOWNLOAD_BUSY_ERROR,
  APP_UPDATE_DOWNLOAD_CANCELLED_ERROR,
  APP_UPDATE_DOWNLOAD_EMPTY_ERROR,
  APP_UPDATE_DOWNLOAD_FAILED_ERROR,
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
 * {detail} of a generic message). Other unknown messages are OS-level texts
 * shown as-is.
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
      return i18nService.t(i18nKey).replace('{detail}', detail);
    }
  }

  return message;
};
