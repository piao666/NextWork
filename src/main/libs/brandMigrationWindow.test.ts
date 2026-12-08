import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  BrowserWindow: vi.fn(),
  app: { getAppPath: vi.fn(() => 'C:/app') },
  ipcMain: {
    on: vi.fn(),
    handle: vi.fn(),
    removeListener: vi.fn(),
    removeHandler: vi.fn(),
    removeAllListeners: vi.fn(),
  },
  loadFile: vi.fn(),
}));

vi.mock('electron', () => ({
  app: mocks.app,
  BrowserWindow: mocks.BrowserWindow,
  ipcMain: mocks.ipcMain,
}));
vi.mock('../appConstants', () => ({ APP_PROFILE: 'prod', PRODUCT_NAME: 'KoniKoni' }));
vi.mock('./mainWindowContentSecurityPolicy', () => ({ buildMainWindowContentSecurityPolicy: () => 'default-src none' }));

type Listener = (event: { sender: unknown }) => unknown;

function fakeIpcMain() {
  const listeners = new Map<string, Set<Listener>>();
  const handlers = new Map<string, Listener>();
  mocks.ipcMain.on.mockImplementation((channel: string, listener: Listener) => {
    listeners.set(channel, (listeners.get(channel) ?? new Set()).add(listener));
  });
  mocks.ipcMain.removeListener.mockImplementation((channel: string, listener: Listener) => {
    listeners.get(channel)?.delete(listener);
  });
  mocks.ipcMain.handle.mockImplementation((channel: string, handler: Listener) => {
    if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
    handlers.set(channel, handler);
  });
  mocks.ipcMain.removeHandler.mockImplementation((channel: string) => { handlers.delete(channel); });
  return {
    listeners, handlers,
    emit: (channel: string, sender: unknown) => [...listeners.get(channel) ?? []].map(listener => listener({ sender })),
    invoke: (channel: string, sender: unknown) => handlers.get(channel)?.({ sender }),
  };
}

function fakeWindow() {
  const window = {
    webContents: { send: vi.fn(), session: { webRequest: { onHeadersReceived: vi.fn() } }, setWindowOpenHandler: vi.fn() },
    setMenu: vi.fn(), loadFile: mocks.loadFile, show: vi.fn(), minimize: vi.fn(),
    maximize: vi.fn(), unmaximize: vi.fn(), isMaximized: vi.fn(() => false),
    isFullScreen: vi.fn(() => false), isFocused: vi.fn(() => true), isDestroyed: vi.fn(() => false),
    on: vi.fn(), once: vi.fn(), removeListener: vi.fn(),
  };
  // `new BrowserWindow(...)` must yield this object: a constructible stub
  // that returns it overrides what `new` produces.
  mocks.BrowserWindow.mockImplementation(function BrowserWindow() { return window; });
  return window;
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

// vi.mock factories re-run after vi.resetModules(), so mocks are wired per
// module instance: resolve the module first, then install its fakes.
async function loadModule() {
  const module = await import('./brandMigrationWindow');
  const ipc = fakeIpcMain();
  const window = fakeWindow();
  return { ...module, ipc, window };
}

describe('startup window controls', () => {
  test('minimizes and toggles the migration window before main.ts is loaded', async () => {
    const { ipc, window, showBrandMigrationWindow } = await loadModule();
    await showBrandMigrationWindow();

    expect(ipc.handlers.has('window:isMaximized')).toBe(true);
    ipc.emit('window-minimize', window.webContents);
    expect(window.minimize).toHaveBeenCalledOnce();

    window.isMaximized.mockReturnValueOnce(true);
    ipc.emit('window-maximize', window.webContents);
    expect(window.unmaximize).toHaveBeenCalledOnce();
    expect(window.maximize).not.toHaveBeenCalled();

    ipc.emit('window-maximize', window.webContents);
    expect(window.maximize).toHaveBeenCalledOnce();

    expect(ipc.invoke('window:isMaximized', window.webContents)).toBe(false);
  });

  test('ignores window control messages from other senders', async () => {
    const { ipc, window, showBrandMigrationWindow } = await loadModule();
    await showBrandMigrationWindow();

    ipc.emit('window-minimize', { id: 'another-webcontents' });
    ipc.emit('window-maximize', { id: 'another-webcontents' });
    expect(window.minimize).not.toHaveBeenCalled();
    expect(window.maximize).not.toHaveBeenCalled();
    expect(window.unmaximize).not.toHaveBeenCalled();
  });

  test('releases every startup listener so main.ts can register the same channels', async () => {
    const { ipc, window, showBrandMigrationWindow, releaseBrandMigrationWindowControls } = await loadModule();
    await showBrandMigrationWindow();
    const boundEvents = window.on.mock.calls.map(call => call[0]);
    expect(boundEvents).toEqual(expect.arrayContaining(['maximize', 'unmaximize', 'focus', 'blur']));

    releaseBrandMigrationWindowControls();

    expect(ipc.handlers.has('window:isMaximized')).toBe(false);
    for (const channel of ['window-minimize', 'window-maximize']) {
      expect(ipc.listeners.get(channel)?.size ?? 0).toBe(0);
    }
    // A later registration must not throw: this is main.ts's module top level.
    expect(() => mocks.ipcMain.handle('window:isMaximized', () => false)).not.toThrow();

    window.minimize.mockClear();
    ipc.emit('window-minimize', window.webContents);
    expect(window.minimize).not.toHaveBeenCalled();
    // Only the four state-forwarding listeners are removed. The window's own
    // 'close'/'closed' guards must survive the handoff.
    const removedEvents = window.removeListener.mock.calls.map(call => call[0]);
    expect(removedEvents).toEqual(['maximize', 'unmaximize', 'focus', 'blur']);
  });

  test('releasing twice and taking the window afterwards stay safe', async () => {
    const { window, showBrandMigrationWindow, releaseBrandMigrationWindowControls, takeBrandMigrationWindow } = await loadModule();
    await showBrandMigrationWindow();

    releaseBrandMigrationWindowControls();
    releaseBrandMigrationWindowControls();
    expect(takeBrandMigrationWindow()).toBe(window);
    expect(takeBrandMigrationWindow()).toBeUndefined();
  });
});
