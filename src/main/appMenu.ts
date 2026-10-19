/**
 * macOS 应用菜单（菜单栏最左侧那一排）的本地化。
 *
 * Electron 在应用没有显式调用 `Menu.setApplicationMenu` 时会挂上一份内置的英文
 * 默认菜单（File / Edit / View / Window / Help），而 macOS 的菜单是**应用级**的：
 * `mainWindow.setMenu(null)` 对它不生效，所以窗口里那行 `setMenu(null)` 只能盖住
 * Windows/Linux。这里给 macOS 单独补一份跟随应用语言（zh/en）的菜单。
 *
 * Windows / Linux 不处理：沿用 `mainWindow.setMenu(null)` + `autoHideMenuBar`。
 */
import { app, Menu, type MenuItemConstructorOptions } from 'electron';

import { t } from './i18n';

export interface AppMenuOptions {
  /** 展示用产品名（PRODUCT_NAME），用于"关于/隐藏/退出"等系统项 */
  productName: string;
  /** 仅开发模式暴露重新加载 / 开发者工具 */
  isDev: boolean;
}

export const buildAppMenuTemplate = ({
  productName,
  isDev,
}: AppMenuOptions): MenuItemConstructorOptions[] => [
  {
    label: productName,
    submenu: [
      { role: 'about', label: t('appMenuAbout', { appName: productName }) },
      { type: 'separator' },
      { role: 'services', label: t('appMenuServices'), submenu: [] },
      { type: 'separator' },
      { role: 'hide', label: t('appMenuHide', { appName: productName }) },
      { role: 'hideOthers', label: t('appMenuHideOthers') },
      { role: 'unhide', label: t('appMenuShowAll') },
      { type: 'separator' },
      { role: 'quit', label: t('appMenuQuit', { appName: productName }) },
    ],
  },
  {
    label: t('appMenuEdit'),
    // 剪贴板与撤销快捷键依赖这里的 role，删掉会导致 Cmd+C/V/A/Z 失效。
    submenu: [
      { role: 'undo', label: t('appMenuUndo') },
      { role: 'redo', label: t('appMenuRedo') },
      { type: 'separator' },
      { role: 'cut', label: t('contextMenuCut') },
      { role: 'copy', label: t('contextMenuCopy') },
      { role: 'paste', label: t('contextMenuPaste') },
      { role: 'pasteAndMatchStyle', label: t('appMenuPasteAndMatchStyle') },
      { role: 'delete', label: t('appMenuDelete') },
      { role: 'selectAll', label: t('contextMenuSelectAll') },
    ],
  },
  {
    label: t('appMenuView'),
    submenu: [
      ...(isDev
        ? ([
            { role: 'reload', label: t('appMenuReload') },
            { role: 'forceReload', label: t('appMenuForceReload') },
            { role: 'toggleDevTools', label: t('appMenuToggleDevTools') },
            { type: 'separator' },
          ] as MenuItemConstructorOptions[])
        : []),
      { role: 'resetZoom', label: t('appMenuActualSize') },
      { role: 'zoomIn', label: t('appMenuZoomIn') },
      { role: 'zoomOut', label: t('appMenuZoomOut') },
      { type: 'separator' },
      { role: 'togglefullscreen', label: t('appMenuToggleFullScreen') },
    ],
  },
  {
    label: t('appMenuWindow'),
    submenu: [
      { role: 'minimize', label: t('appMenuMinimize') },
      { role: 'zoom', label: t('appMenuZoom') },
      { type: 'separator' },
      { role: 'front', label: t('appMenuFront') },
      { role: 'close', label: t('appMenuClose') },
    ],
  },
];

/**
 * 应用（或重建）macOS 应用菜单。语言切换后需再调一次，菜单文本才会跟着变。
 * 非 macOS 平台直接返回，不做任何事。
 */
export const applyMacAppMenu = (options: AppMenuOptions): void => {
  if (process.platform !== 'darwin') return;
  if (!app.isReady()) return;

  Menu.setApplicationMenu(Menu.buildFromTemplate(buildAppMenuTemplate(options)));
};