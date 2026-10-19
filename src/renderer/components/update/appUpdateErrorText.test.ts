import { afterEach, describe, expect, test } from 'vitest';

import {
  APP_UPDATE_DOWNLOAD_HTTP_ERROR,
  APP_UPDATE_DOWNLOAD_INCOMPLETE_ERROR,
  APP_UPDATE_DOWNLOAD_TIMEOUT_ERROR,
  APP_UPDATE_DOWNLOAD_URL_INVALID_ERROR,
  APP_UPDATE_ELEVATION_DECLINED_ERROR,
  APP_UPDATE_FILE_INVALID_ERROR,
  APP_UPDATE_INSTALL_REFUSE_NOT_OWNED_ERROR,
  APP_UPDATE_MARKER_DETAIL_SEPARATOR,
  APP_UPDATE_URL_UNTRUSTED_ERROR,
} from '../../../shared/appUpdate/constants';
import { i18nService } from '../../services/i18n';
import { formatAppUpdateError, MARKER_I18N_KEYS } from './appUpdateErrorText';

describe('formatAppUpdateError', () => {
  afterEach(() => {
    i18nService.setLanguage('zh', { persist: false });
  });

  test('localizes stable Windows update errors in Chinese', () => {
    i18nService.setLanguage('zh', { persist: false });

    expect(formatAppUpdateError(APP_UPDATE_ELEVATION_DECLINED_ERROR)).toContain(
      '系统授权',
    );
    expect(formatAppUpdateError(APP_UPDATE_URL_UNTRUSTED_ERROR)).toContain(
      'HTTPS 安全要求',
    );
    expect(formatAppUpdateError(APP_UPDATE_FILE_INVALID_ERROR)).toContain(
      '文件校验失败',
    );
    expect(formatAppUpdateError(APP_UPDATE_DOWNLOAD_TIMEOUT_ERROR)).toContain(
      '下载超时',
    );
  });

  test('localizes every registered marker in both languages', () => {
    for (const language of ['zh', 'en'] as const) {
      i18nService.setLanguage(language, { persist: false });

      for (const [marker, i18nKey, hasDetail] of MARKER_I18N_KEYS) {
        const message = hasDetail
          ? `${marker}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}probe`
          : marker;
        const localized = formatAppUpdateError(message);
        expect(localized, `${language} ${marker} (${i18nKey})`).not.toBe(message);
        expect(localized.length, `${language} ${marker}`).toBeGreaterThan(0);
      }
    }
  });

  test('localizes an unsafe update URL in English', () => {
    i18nService.setLanguage('en', { persist: false });

    expect(formatAppUpdateError(APP_UPDATE_URL_UNTRUSTED_ERROR)).toContain(
      'HTTPS safety requirements',
    );
  });

  test('keeps the verbatim detail of parameterized markers', () => {
    i18nService.setLanguage('zh', { persist: false });

    expect(
      formatAppUpdateError(
        `${APP_UPDATE_DOWNLOAD_HTTP_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}503`,
      ),
    ).toContain('503');
    expect(
      formatAppUpdateError(
        `${APP_UPDATE_DOWNLOAD_INCOMPLETE_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}1000/990`,
      ),
    ).toContain('1000/990');
    expect(
      formatAppUpdateError(
        `${APP_UPDATE_DOWNLOAD_URL_INVALID_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}https://example.com/x.exe`,
      ),
    ).toContain('https://example.com/x.exe');
    expect(
      formatAppUpdateError(
        `${APP_UPDATE_INSTALL_REFUSE_NOT_OWNED_ERROR}${APP_UPDATE_MARKER_DETAIL_SEPARATOR}/Applications/Foo.app (com.foo.bar)`,
      ),
    ).toContain('/Applications/Foo.app (com.foo.bar)');
  });

  test('localizes known OS-level error texts', () => {
    i18nService.setLanguage('zh', { persist: false });

    expect(formatAppUpdateError('Access is denied.')).toContain('权限');
    expect(formatAppUpdateError('The operation was canceled by the user.')).toContain('取消');
  });

  test('localizes known network error codes in both languages', () => {
    i18nService.setLanguage('zh', { persist: false });

    expect(formatAppUpdateError('net::ERR_NAME_NOT_RESOLVED')).toContain('域名解析失败');
    expect(formatAppUpdateError('net::ERR_INTERNET_DISCONNECTED')).toContain('网络已断开');
    expect(formatAppUpdateError('net::ERR_CONNECTION_TIMED_OUT')).toContain('超时');
    expect(formatAppUpdateError('net::ERR_PROXY_CONNECTION_FAILED')).toContain('代理');

    i18nService.setLanguage('en', { persist: false });
    expect(formatAppUpdateError('net::ERR_NAME_NOT_RESOLVED')).toContain('name resolution failed');
    expect(formatAppUpdateError('net::ERR_INTERNET_DISCONNECTED')).toContain('offline');
  });

  test('folds unknown network error codes into a generic message keeping the code', () => {
    i18nService.setLanguage('zh', { persist: false });

    const localized = formatAppUpdateError('net::ERR_SOMETHING_ODD');
    expect(localized).toContain('网络异常');
    expect(localized).toContain('net::ERR_SOMETHING_ODD');
  });

  test('preserves unknown operating-system messages', () => {
    expect(formatAppUpdateError('Some unexpected system message.')).toBe('Some unexpected system message.');
  });
});
