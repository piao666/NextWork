import type { MenuItemConstructorOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { setApplicationMenuMock, buildFromTemplateMock } = vi.hoisted(() => ({
  setApplicationMenuMock: vi.fn(),
  buildFromTemplateMock: vi.fn((template: unknown) => template),
}));

vi.mock('electron', () => ({
  app: { isReady: () => true },
  Menu: {
    buildFromTemplate: buildFromTemplateMock,
    setApplicationMenu: setApplicationMenuMock,
  },
}));

import { applyMacAppMenu, buildAppMenuTemplate } from './appMenu';
import { setLanguage } from './i18n';

const TEST_PRODUCT_NAME = 'NextWork Test';

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');

const setPlatform = (platform: NodeJS.Platform) => {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
};

const topLabels = (template: MenuItemConstructorOptions[]) => template.map(item => item.label);

const submenuOf = (template: MenuItemConstructorOptions[], index: number) =>
  (template[index].submenu ?? []) as MenuItemConstructorOptions[];

const rolesOf = (menu: MenuItemConstructorOptions[]) =>
  menu.filter(item => item.role).map(item => item.role);

beforeEach(() => {
  setApplicationMenuMock.mockClear();
  buildFromTemplateMock.mockClear();
  setLanguage('zh');
});

afterEach(() => {
  if (originalPlatformDescriptor) {
    Object.defineProperty(process, 'platform', originalPlatformDescriptor);
  }
  setLanguage('zh');
});

describe('buildAppMenuTemplate', () => {
  it('中文语言下菜单栏标题与系统项均为中文', () => {
    const template = buildAppMenuTemplate({ productName: TEST_PRODUCT_NAME, isDev: false });

    expect(topLabels(template)).toEqual([TEST_PRODUCT_NAME, '编辑', '视图', '窗口']);

    const appMenu = submenuOf(template, 0);
    expect(appMenu[0]).toMatchObject({ role: 'about', label: `关于 ${TEST_PRODUCT_NAME}` });
    const appLabels = appMenu.map(item => item.label);
    expect(appLabels).toContain('服务');
    expect(appLabels).toContain('隐藏其他');
    expect(appLabels).toContain(`退出 ${TEST_PRODUCT_NAME}`);

    const windowMenu = submenuOf(template, 3);
    expect(windowMenu.map(item => item.label)).toContain('最小化');
    expect(rolesOf(windowMenu)).toContain('zoom');
  });

  it('编辑菜单保留剪贴板快捷键所需的 role，并带上中文 label', () => {
    const editMenu = submenuOf(
      buildAppMenuTemplate({ productName: TEST_PRODUCT_NAME, isDev: false }),
      1,
    );

    expect(rolesOf(editMenu)).toEqual([
      'undo',
      'redo',
      'cut',
      'copy',
      'paste',
      'pasteAndMatchStyle',
      'delete',
      'selectAll',
    ]);
    expect(editMenu.filter(item => item.role).every(item => Boolean(item.label))).toBe(true);
  });

  it('英文语言下切回英文文案', () => {
    setLanguage('en');

    const template = buildAppMenuTemplate({ productName: TEST_PRODUCT_NAME, isDev: false });

    expect(topLabels(template)).toEqual([TEST_PRODUCT_NAME, 'Edit', 'View', 'Window']);
    expect(submenuOf(template, 0)[0].label).toBe(`About ${TEST_PRODUCT_NAME}`);
  });

  it('仅开发模式暴露重新加载与开发者工具', () => {
    const prodTemplate = buildAppMenuTemplate({ productName: TEST_PRODUCT_NAME, isDev: false });
    expect(rolesOf(submenuOf(prodTemplate, 2))).not.toContain('toggleDevTools');

    const devTemplate = buildAppMenuTemplate({ productName: TEST_PRODUCT_NAME, isDev: true });
    const devViewRoles = rolesOf(submenuOf(devTemplate, 2));
    expect(devViewRoles).toContain('reload');
    expect(devViewRoles).toContain('toggleDevTools');
    expect(devViewRoles).toContain('togglefullscreen');
  });
});

describe('applyMacAppMenu', () => {
  it('macOS 上设置应用级菜单', () => {
    setPlatform('darwin');

    applyMacAppMenu({ productName: TEST_PRODUCT_NAME, isDev: false });

    expect(buildFromTemplateMock).toHaveBeenCalledTimes(1);
    expect(setApplicationMenuMock).toHaveBeenCalledTimes(1);
  });

  it('非 macOS 平台不触碰应用菜单（Windows/Linux 沿用窗口 setMenu(null)）', () => {
    setPlatform('win32');

    applyMacAppMenu({ productName: TEST_PRODUCT_NAME, isDev: false });

    expect(setApplicationMenuMock).not.toHaveBeenCalled();
  });
});