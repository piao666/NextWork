import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'path';

import { BRAND_MIGRATION_QUERY, BrandMigrationIpc, BrandMigrationPhase, type BrandMigrationState, mergeBrandMigrationState } from '../../shared/branding/migration';
import { APP_PROFILE, PRODUCT_NAME } from '../appConstants';
import { buildMainWindowContentSecurityPolicy } from './mainWindowContentSecurityPolicy';

let startupWindow: BrowserWindow | undefined;
let state: BrandMigrationState = { phase: BrandMigrationPhase.Migrating };
let handedOff = false;
let releaseWindowControls: (() => void) | undefined;

export function setBrandMigrationState(next: BrandMigrationState): void {
  state = mergeBrandMigrationState(state, next);
  if (startupWindow && !startupWindow.isDestroyed()) startupWindow.webContents.send(BrandMigrationIpc.Changed, state);
}

export function hasBrandMigrationWindow(): boolean {
  return Boolean(startupWindow && !startupWindow.isDestroyed());
}

export function takeBrandMigrationWindow(): BrowserWindow | undefined {
  if (!startupWindow || startupWindow.isDestroyed() || handedOff) return undefined;
  handedOff = true;
  // Normally released before main.ts is imported; kept as an idempotent guard.
  releaseBrandMigrationWindowControls();
  return startupWindow;
}

/** Must run before main.ts is imported: its module top level registers
 * `window:isMaximized` with `ipcMain.handle`, and a second handler throws.
 * The `on` listeners would otherwise minimize the window twice. */
export function releaseBrandMigrationWindowControls(): void {
  releaseWindowControls?.();
  releaseWindowControls = undefined;
}

// Same renderer channels as main.ts. Until main.ts is imported, these
// messages have no listener, so the frameless migration window could neither
// be minimized nor maximized from its own title bar.
const StartupWindowIpc = {
  Minimize: 'window-minimize',
  Maximize: 'window-maximize',
  IsMaximized: 'window:isMaximized',
  StateChanged: 'window:state-changed',
} as const;

function installStartupWindowControls(window: BrowserWindow): () => void {
  const isOwnWindow = (event: { sender: Electron.WebContents }) => event.sender === window.webContents;
  const onMinimize = (event: Electron.IpcMainEvent) => { if (isOwnWindow(event)) window.minimize(); };
  const onMaximize = (event: Electron.IpcMainEvent) => {
    if (!isOwnWindow(event)) return;
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
  };
  const isMaximized = (event: Electron.IpcMainInvokeEvent) => {
    if (!isOwnWindow(event)) throw new Error('Untrusted startup window request');
    return window.isMaximized();
  };
  ipcMain.on(StartupWindowIpc.Minimize, onMinimize);
  ipcMain.on(StartupWindowIpc.Maximize, onMaximize);
  ipcMain.handle(StartupWindowIpc.IsMaximized, isMaximized);
  const emitState = () => {
    if (window.isDestroyed()) return;
    window.webContents.send(StartupWindowIpc.StateChanged, {
      isMaximized: window.isMaximized(), isFullscreen: window.isFullScreen(), isFocused: window.isFocused(),
    });
  };
  window.on('maximize', emitState);
  window.on('unmaximize', emitState);
  window.on('focus', emitState);
  window.on('blur', emitState);
  return () => {
    ipcMain.removeListener(StartupWindowIpc.Minimize, onMinimize);
    ipcMain.removeListener(StartupWindowIpc.Maximize, onMaximize);
    ipcMain.removeHandler(StartupWindowIpc.IsMaximized);
    window.removeListener('maximize', emitState);
    window.removeListener('unmaximize', emitState);
    window.removeListener('focus', emitState);
    window.removeListener('blur', emitState);
  };
}

export async function showBrandMigrationWindow(): Promise<BrowserWindow> {
  const isDev = process.env.NODE_ENV === 'development';
  const window = new BrowserWindow({
    width: 1200, height: 800, minWidth: 800, minHeight: 600,
    title: PRODUCT_NAME, backgroundColor: '#F8F9FB', show: false,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 20, y: 26 } }
      : { frame: false }),
    webPreferences: {
      sandbox: false, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      preload: path.join(__dirname, '..', 'preload.js'),
      additionalArguments: [`--nextwork-app-profile=${APP_PROFILE}`],
      backgroundThrottling: false, spellcheck: false, webviewTag: true, devTools: isDev,
      enableWebSQL: false, autoplayPolicy: 'document-user-activation-required',
      disableDialogs: true, navigateOnDragDrop: false,
    },
  });
  startupWindow = window;
  window.setMenu(null);
  // main.ts installs its normal request policy after migration. Protect the
  // initial document now: its CSP remains active when App mounts without reload.
  const contentSecurityPolicy = buildMainWindowContentSecurityPolicy({
    isDev, devPort: new URL(process.env.ELECTRON_START_URL || 'http://localhost:5180').port, allowWordWasm: true,
  });
  window.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({ responseHeaders: details.resourceType === 'mainFrame'
      ? { ...details.responseHeaders, 'Content-Security-Policy': [contentSecurityPolicy] }
      : details.responseHeaders });
  });
  ipcMain.handle(BrandMigrationIpc.GetState, event => {
    if (event.sender !== window.webContents) throw new Error('Untrusted migration state request');
    return state;
  });
  ipcMain.on(BrandMigrationIpc.Exit, event => {
    if (event.sender === window.webContents) app.exit(1);
  });
  window.on('close', event => {
    if (!handedOff && state.phase !== BrandMigrationPhase.Failed) event.preventDefault();
  });
  window.on('closed', () => {
    releaseBrandMigrationWindowControls();
    ipcMain.removeHandler(BrandMigrationIpc.GetState);
    ipcMain.removeAllListeners(BrandMigrationIpc.Exit);
    if (!handedOff) app.exit(1);
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // The title bar can be used as soon as the window is visible.
  releaseWindowControls = installStartupWindowControls(window);
  // Only the local renderer is loaded; no business services are imported in migration mode.
  if (isDev) {
    const url = new URL(process.env.ELECTRON_START_URL || 'http://localhost:5180');
    url.searchParams.set(BRAND_MIGRATION_QUERY, '1');
    await window.loadURL(url.href);
  } else {
    await window.loadFile(path.join(app.getAppPath(), 'dist', 'index.html'), { query: { [BRAND_MIGRATION_QUERY]: '1' } });
  }
  window.show();
  return window;
}
