import path from 'path';

import {
  APP_UPDATE_MARKER_DETAIL_SEPARATOR,
  APP_UPDATE_URL_CHANNEL_MISMATCH_ERROR,
  APP_UPDATE_URL_UNTRUSTED_ERROR,
} from '../../shared/appUpdate/constants';
import type { NextworkAppProfile } from '../../shared/runtimeEnvironment';

export const WindowsInstallerUrlPolicyFailure = {
  InvalidUrl: 'invalid-url',
  InsecureProtocol: 'insecure-protocol',
  CredentialsPresent: 'credentials-present',
  FragmentPresent: 'fragment-present',
  UnapprovedPort: 'unapproved-port',
  InvalidExtension: 'invalid-extension',
} as const;

export type WindowsInstallerUrlPolicyFailure =
  typeof WindowsInstallerUrlPolicyFailure[keyof typeof WindowsInstallerUrlPolicyFailure];

export type WindowsInstallerUrlPolicyResult =
  | { trusted: true; url: URL }
  | { trusted: false; reason: WindowsInstallerUrlPolicyFailure };

export const WINDOWS_INSTALLER_URL_POLICY_VERSION = 2 as const;

export interface WindowsInstallerUrlPolicyReceipt {
  policyVersion: typeof WINDOWS_INSTALLER_URL_POLICY_VERSION;
  /**
   * Transport provenance for a request that disallows HTTP redirects.
   * `finalOrigin` is retained for persisted-record compatibility and must equal
   * `inputOrigin`; neither value proves publisher authenticity.
   */
  inputOrigin: string;
  finalOrigin: string;
}

/**
 * Enforce the transport-level policy that is stable across CDN changes.
 * This deliberately does not authenticate the publisher or pin an origin;
 * signed release metadata and Authenticode verification are separate work.
 */
export function validateWindowsInstallerUrl(
  rawUrl: string,
): WindowsInstallerUrlPolicyResult {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { trusted: false, reason: WindowsInstallerUrlPolicyFailure.InvalidUrl };
  }

  if (url.protocol !== 'https:') {
    return { trusted: false, reason: WindowsInstallerUrlPolicyFailure.InsecureProtocol };
  }
  if (url.username || url.password) {
    return { trusted: false, reason: WindowsInstallerUrlPolicyFailure.CredentialsPresent };
  }
  if (url.hash) {
    return { trusted: false, reason: WindowsInstallerUrlPolicyFailure.FragmentPresent };
  }

  // WHATWG URL normalizes an explicit :443 to the default empty port.
  if (url.port) {
    return { trusted: false, reason: WindowsInstallerUrlPolicyFailure.UnapprovedPort };
  }
  if (path.posix.extname(url.pathname).toLowerCase() !== '.exe') {
    return { trusted: false, reason: WindowsInstallerUrlPolicyFailure.InvalidExtension };
  }

  return { trusted: true, url };
}

/** Validate a canonical origin previously emitted by URL.origin. */
export function isSecureWindowsInstallerOrigin(rawOrigin: string): boolean {
  try {
    const url = new URL(rawOrigin);
    return (
      url.protocol === 'https:'
      && !url.username
      && !url.password
      && !url.port
      && !url.search
      && !url.hash
      && url.pathname === '/'
      && url.origin === rawOrigin
    );
  } catch {
    return false;
  }
}

/**
 * 测试渠道的文件名标识：测试包命名是 `NextWork-Test-Setup-...`，生产包是
 * `NextWork-Setup-....exe`（见 appUpdateUrlPolicy.test.ts 留档的真实地址）。
 *
 * 只认文件名，不认目录。2026-11-02 教训：服务端发版流程会把生产构建放进测试目录
 * （`nextwork-test/2.0.0-prd-test/NextWork-Setup-2.0.0-...exe`，验证完再转正），
 * 目录在 OSS 上是随便摆的，不是包的身份；文件名前缀才是发版流程打在包上的标识。
 * 旧的 `/nextwork-test/` 目录规则正是误拦这批包的元凶，已删。
 */
const TEST_CHANNEL_FILENAME_PATTERN = /(?:nextwork|konikoni)-test[-\s]/i;

/**
 * 这个 Windows 安装包 URL 是不是**另一个渠道**的。
 *
 * macOS 侧的对等物是 appUpdateInstaller.ts 的 getOwnedMacBundleIds()：那边能读
 * .app 的 CFBundleIdentifier，装错渠道会被 assertCanReplaceMacTarget 直接拒掉。
 * Windows 没有 bundleId 可读，只能从下载 URL 判渠道——这就是 Windows 链路原先
 * 缺的那道闸。
 *
 * 只做单向：生产包拒绝测试渠道。反向不拦——测试同学经常要拿生产包复现问题，且
 * 装到生产包对测试环境没有破坏性。
 *
 * 2026-10-20 线上案例：生产包（0.3.3）的更新源被本地 testMode 残留拽到测试域名，
 * 测试服务器把 NextWork-Test-Setup-1.0.3 当新版发回来。当时唯一的校验是
 * validateWindowsInstallerUrl（只查 https / 端口 / 后缀，注释里自己写了
 * "does not authenticate the publisher"），任何 https 的 .exe 都放行，于是安装器
 * 装的是另一个产品、线上版本体一行没动，重启后又"检测到新版本"，无限循环。
 *
 * 注意：0.3.3 那代没有本函数，所以这道闸只对新版本生效。
 */
export function isForeignChannelWindowsInstallerUrl(
  rawUrl: string,
  appProfile: NextworkAppProfile,
): boolean {
  if (appProfile !== 'prod') {
    return false;
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }

  const pathname = url.pathname.toLowerCase();
  return TEST_CHANNEL_FILENAME_PATTERN.test(path.posix.basename(pathname));
}

export class AppUpdateUrlChannelMismatchError extends Error {
  readonly url: string;

  constructor(url: string) {
    super(`${APP_UPDATE_URL_CHANNEL_MISMATCH_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}${url}`);
    this.name = 'AppUpdateUrlChannelMismatchError';
    this.url = url;
  }
}

/**
 * 拒绝别的渠道的安装包。与 validateWindowsInstallerUrl 是两道独立的闸：那道查
 * 传输层（https / 端口 / 后缀），这道查"是不是我这个产品的渠道"。
 */
export function assertOwnedWindowsInstallerChannel(
  rawUrl: string,
  appProfile: NextworkAppProfile,
): void {
  if (isForeignChannelWindowsInstallerUrl(rawUrl, appProfile)) {
    throw new AppUpdateUrlChannelMismatchError(rawUrl);
  }
}

export class AppUpdateUrlUntrustedError extends Error {
  readonly reason: WindowsInstallerUrlPolicyFailure;

  constructor(reason: WindowsInstallerUrlPolicyFailure) {
    super(APP_UPDATE_URL_UNTRUSTED_ERROR);
    this.name = 'AppUpdateUrlUntrustedError';
    this.reason = reason;
  }
}

export function assertTrustedWindowsInstallerUrl(
  rawUrl: string,
): URL {
  const result = validateWindowsInstallerUrl(rawUrl);
  if ('reason' in result) {
    throw new AppUpdateUrlUntrustedError(result.reason);
  }
  return result.url;
}
