import { afterEach, describe, expect, test } from 'vitest';

import {
  APP_UPDATE_DOWNLOAD_FILE_ERROR,
  APP_UPDATE_DOWNLOAD_HTTP_ERROR,
  APP_UPDATE_DOWNLOAD_INCOMPLETE_ERROR,
  APP_UPDATE_DOWNLOAD_TIMEOUT_ERROR,
  APP_UPDATE_DOWNLOAD_URL_INVALID_ERROR,
  APP_UPDATE_ELEVATION_DECLINED_ERROR,
  APP_UPDATE_FILE_INVALID_ERROR,
  APP_UPDATE_INSTALL_FILE_ERROR,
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

  test('folds an unrecognized raw OS message into the generic Chinese message', () => {
    i18nService.setLanguage('zh', { persist: false });

    const localized = formatAppUpdateError('Some unexpected system message.');
    expect(localized).toContain('更新失败');
    // 原始英文报错不得原样透到界面
    expect(localized).toBe('更新失败，请稍后重试。若多次失败，请前往官网下载最新版本');
  });

  test('folds an unrecognized message in English too', () => {
    i18nService.setLanguage('en', { persist: false });

    expect(formatAppUpdateError('Some unexpected system message.')).toContain('Update failed');
  });

  test('localizes a raw Node fs error that reached the renderer without a marker', () => {
    // 旧版主进程（或其它调用方）可能直接把 Node 的英文报错写进 errorMessage。
    // 渲染层兜底必须保证它不会原样显示。
    i18nService.setLanguage('zh', { persist: false });

    const localized = formatAppUpdateError(
      "EACCES: permission denied, open '/Users/x/Library/Application Support/NextWorkTest/updates/x.dmg.download'",
    );
    expect(localized).not.toContain('EACCES');
    expect(localized).toContain('更新失败');
  });

  test('localizes fs error codes folded by the main process, per stage', () => {
    i18nService.setLanguage('zh', { persist: false });
    const sep = APP_UPDATE_MARKER_DETAIL_SEPARATOR;

    // 测试机实测报错：updates 目录无写权限
    expect(formatAppUpdateError(`${APP_UPDATE_DOWNLOAD_FILE_ERROR}${sep}EACCES`)).toContain('没有权限');
    expect(formatAppUpdateError(`${APP_UPDATE_DOWNLOAD_FILE_ERROR}${sep}EACCES`)).toContain('更新失败');
    expect(formatAppUpdateError(`${APP_UPDATE_DOWNLOAD_FILE_ERROR}${sep}ENOSPC`)).toContain('磁盘剩余空间不足');
    expect(formatAppUpdateError(`${APP_UPDATE_DOWNLOAD_FILE_ERROR}${sep}ENOENT`)).toContain('更新目录不存在');
    // 未登记的 code 落到通用文件错误文案，且保留 code 供排查
    const unknown = formatAppUpdateError(`${APP_UPDATE_DOWNLOAD_FILE_ERROR}${sep}EIO`);
    expect(unknown).toContain('本地文件读写异常');
    expect(unknown).toContain('EIO');

    // 安装阶段有自己的文案
    expect(formatAppUpdateError(`${APP_UPDATE_INSTALL_FILE_ERROR}${sep}EACCES`)).toContain('安装失败');
    expect(formatAppUpdateError(`${APP_UPDATE_INSTALL_FILE_ERROR}${sep}EACCES`)).toContain('管理员');
    expect(formatAppUpdateError(`${APP_UPDATE_INSTALL_FILE_ERROR}${sep}EBUSY`)).toContain('被其他程序占用');
  });

  test('keeps translating the OS texts the main process passes through verbatim', () => {
    // 主进程只折叠 Node fs 错误，其余原样透出；这两句靠渲染层精确匹配翻译，
    // 兜底不能抢在它们前面生效。
    i18nService.setLanguage('zh', { persist: false });

    expect(formatAppUpdateError('Access is denied.')).toContain('权限');
    expect(formatAppUpdateError('net::ERR_NAME_NOT_RESOLVED')).toContain('域名解析失败');
  });

  test('uses one wording for the failed-update title in both badge and modal', () => {
    i18nService.setLanguage('zh', { persist: false });

    expect(i18nService.t('updateErrorPill')).toBe('更新失败');
  });
});
