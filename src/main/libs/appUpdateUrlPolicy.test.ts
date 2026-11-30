import { describe, expect, test } from 'vitest';

import {
  APP_UPDATE_URL_CHANNEL_MISMATCH_ERROR,
  APP_UPDATE_URL_UNTRUSTED_ERROR,
} from '../../shared/appUpdate/constants';
import {
  assertOwnedWindowsInstallerChannel,
  assertTrustedWindowsInstallerUrl,
  isForeignChannelWindowsInstallerUrl,
  isSecureWindowsInstallerOrigin,
  validateWindowsInstallerUrl,
  WindowsInstallerUrlPolicyFailure,
} from './appUpdateUrlPolicy';

describe('Windows installer URL policy', () => {
  test.each([
    'https://downloads.example.com/releases/LobsterAI.EXE?channel=prod',
    'https://replacement-cdn.example.net/releases/LobsterAI.exe',
  ])('accepts a transport-safe HTTPS exe URL without pinning its origin: %s', url => {
    expect(validateWindowsInstallerUrl(url)).toMatchObject({ trusted: true });
  });

  test.each([
    ['http://downloads.example.com/setup.exe', WindowsInstallerUrlPolicyFailure.InsecureProtocol],
    [
      'https://user:secret@downloads.example.com/setup.exe',
      WindowsInstallerUrlPolicyFailure.CredentialsPresent,
    ],
    [
      'https://downloads.example.com/setup.exe#open',
      WindowsInstallerUrlPolicyFailure.FragmentPresent,
    ],
    [
      'https://downloads.example.com:8443/setup.exe',
      WindowsInstallerUrlPolicyFailure.UnapprovedPort,
    ],
    [
      'https://downloads.example.com/setup.dmg',
      WindowsInstallerUrlPolicyFailure.InvalidExtension,
    ],
  ])('rejects %s', (url, reason) => {
    expect(validateWindowsInstallerUrl(url)).toEqual({
      trusted: false,
      reason,
    });
  });

  test('validates dynamic receipt origins without treating them as an allowlist', () => {
    expect(isSecureWindowsInstallerOrigin('https://downloads.example.com')).toBe(true);
    expect(isSecureWindowsInstallerOrigin('https://replacement-cdn.example.net')).toBe(true);
    expect(isSecureWindowsInstallerOrigin('http://downloads.example.com')).toBe(false);
    expect(isSecureWindowsInstallerOrigin('https://downloads.example.com:8443')).toBe(false);
  });

  test('throws the stable cross-process error marker', () => {
    expect(() =>
      assertTrustedWindowsInstallerUrl('http://downloads.example.com/setup.exe'),
    ).toThrow(APP_UPDATE_URL_UNTRUSTED_ERROR);
  });
});

describe('Windows installer channel ownership', () => {
  test('recognizes the renamed test installer without relying on its parent directory', () => {
    expect(isForeignChannelWindowsInstallerUrl('https://updates.example.com/KoniKoni-Test-Setup-1.2.0.exe', 'prod')).toBe(true);
    expect(isForeignChannelWindowsInstallerUrl('https://updates.example.com/KoniKoni-Test-Setup-1.2.0.exe', 'test')).toBe(false);
    expect(isForeignChannelWindowsInstallerUrl('https://updates.example.com/nextwork-test/KoniKoni-Setup-1.2.0.exe', 'prod')).toBe(false);
  });

  // 真实下发过的两个地址（测试服 2026-10-14 那批）。
  const PROD_INSTALLER_URL =
    'https://nextclaw.oss-cn-hangzhou.aliyuncs.com/NextWorkClient/v0.3.3/NextWork-Setup-0.3.3-x64.exe';
  const TEST_INSTALLER_URL =
    'https://nextclaw.oss-cn-hangzhou.aliyuncs.com/nextwork-test/NextWork-Test-Setup-1.0.3-x64-20261014000300.exe';
  // 发布目录层将来被改掉时的冗余保险：只剩文件名也认得出来。
  const TEST_INSTALLER_URL_FLAT =
    'https://nextclaw.oss-cn-hangzhou.aliyuncs.com/NextWork-Test-Setup-1.0.3-x64.exe';
  // 2026-11-02 真实地址：生产构建（NextWork-Setup-）躺在测试目录 /nextwork-test/2.0.0-prd-test/
  // 里等转正。包身份看文件名不看目录，这批必须放行——目录规则当年误拦的就是它。
  const PRD_BUILD_IN_TEST_DIR_URL =
    'https://nextclaw.oss-cn-hangzhou.aliyuncs.com/nextwork-test/2.0.0-prd-test/NextWork-Setup-2.0.0-x64.exe';

  test('flags the test channel for a production build', () => {
    expect(isForeignChannelWindowsInstallerUrl(TEST_INSTALLER_URL, 'prod')).toBe(true);
    expect(isForeignChannelWindowsInstallerUrl(TEST_INSTALLER_URL_FLAT, 'prod')).toBe(true);
    expect(isForeignChannelWindowsInstallerUrl(PROD_INSTALLER_URL, 'prod')).toBe(false);
    // 测试目录不是包身份：躺在里面的生产构建照常放行。
    expect(isForeignChannelWindowsInstallerUrl(PRD_BUILD_IN_TEST_DIR_URL, 'prod')).toBe(false);
  });

  test('leaves non-production builds unrestricted (testing reuses production packages)', () => {
    const nonProdProfiles = ['test', 'dev', 'dev-prod'] as const;
    for (const profile of nonProdProfiles) {
      expect(isForeignChannelWindowsInstallerUrl(TEST_INSTALLER_URL, profile)).toBe(false);
      expect(isForeignChannelWindowsInstallerUrl(PROD_INSTALLER_URL, profile)).toBe(false);
    }
  });

  test('never flags an unparseable URL — the transport policy owns that case', () => {
    expect(isForeignChannelWindowsInstallerUrl('not a url', 'prod')).toBe(false);
  });

  test('assert throws the stable cross-process marker and passes owned URLs', () => {
    expect(() => assertOwnedWindowsInstallerChannel(TEST_INSTALLER_URL, 'prod'))
      .toThrow(APP_UPDATE_URL_CHANNEL_MISMATCH_ERROR);
    expect(() => assertOwnedWindowsInstallerChannel(PROD_INSTALLER_URL, 'prod'))
      .not.toThrow();
    expect(() => assertOwnedWindowsInstallerChannel(TEST_INSTALLER_URL, 'test'))
      .not.toThrow();
  });
});
