import type { BrowserWindow, Session, WebContents } from 'electron';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mediaMocks = vi.hoisted(() => ({
  getMediaAccessStatus: vi.fn(() => 'granted'),
  askForMediaAccess: vi.fn(async () => true),
}));

vi.mock('electron', () => ({ systemPreferences: mediaMocks }));

import { registerVoiceInputPermissionHandler, RendererPermission } from './voiceInputPermission';

type RequestHandler = NonNullable<Parameters<Session['setPermissionRequestHandler']>[0]>;
type CheckHandler = NonNullable<Parameters<Session['setPermissionCheckHandler']>[0]>;

const APP_URL = 'file:///Applications/NextWork.app/Contents/Resources/app.asar/dist/index.html';

function setup(url = APP_URL, isDev = false, startUrl?: string) {
  const webContents = { getURL: () => url } as WebContents;
  const mainWindow = { webContents } as BrowserWindow;
  const setRequestHandler = vi.fn();
  const setCheckHandler = vi.fn();
  registerVoiceInputPermissionHandler({
    session: {
      setPermissionRequestHandler: setRequestHandler,
      setPermissionCheckHandler: setCheckHandler,
    } as unknown as Session,
    getMainWindow: () => mainWindow,
    isDev,
    startUrl,
  });
  const request = setRequestHandler.mock.calls[0][0] as RequestHandler;
  const check = setCheckHandler.mock.calls[0][0] as CheckHandler;
  const details = { requestingUrl: url, isMainFrame: true };
  return { webContents, request, check, details };
}

beforeEach(() => vi.clearAllMocks());

describe('renderer clipboard permissions', () => {
  test.each([RendererPermission.ClipboardRead, RendererPermission.ClipboardWrite])(
    'allows %s for the packaged application main frame', permission => {
      const { webContents, request, check, details } = setup();
      const callback = vi.fn();
      expect(check(webContents, permission, 'file://', details)).toBe(true);
      request(webContents, permission, callback, details);
      expect(callback).toHaveBeenCalledExactlyOnceWith(true);
      expect(mediaMocks.getMediaAccessStatus).not.toHaveBeenCalled();
    },
  );

  test.each([
    ['http://localhost:5180/', undefined],
    ['http://localhost:5175/', 'http://localhost:5175/'],
  ])('allows the configured development page %s', (url, startUrl) => {
    const { webContents, check, details } = setup(url, true, startUrl);
    expect(check(webContents, RendererPermission.ClipboardRead, url, details)).toBe(true);
  });

  test.each([
    { requestingUrl: APP_URL, isMainFrame: false },
    { requestingUrl: 'https://example.com/', isMainFrame: false },
    { requestingUrl: 'file:///Users/test/Downloads/untrusted.html', isMainFrame: true },
    { requestingUrl: 'https://example.com/', isMainFrame: true },
    { requestingUrl: '', isMainFrame: true },
    { requestingUrl: 'invalid url', isMainFrame: true },
  ])('denies untrusted requests: %j', details => {
    const { webContents, request, check } = setup();
    for (const permission of [RendererPermission.ClipboardRead, RendererPermission.ClipboardWrite]) {
      const callback = vi.fn();
      expect(check(webContents, permission, 'file://', details)).toBe(false);
      request(webContents, permission, callback, details);
      expect(callback).toHaveBeenCalledExactlyOnceWith(false);
    }
  });

  test('denies another window even when it uses the application URL', () => {
    const { request, check, details } = setup();
    const otherContents = { getURL: () => APP_URL } as WebContents;
    const callback = vi.fn();
    expect(check(otherContents, RendererPermission.ClipboardRead, 'file://', details)).toBe(false);
    expect(check(null, RendererPermission.ClipboardRead, 'file://', details)).toBe(false);
    request(otherContents, RendererPermission.ClipboardRead, callback, details);
    expect(callback).toHaveBeenCalledExactlyOnceWith(false);
  });

  test.each([
    ['https://example.com/', false, undefined],
    ['http://localhost:5180/', false, undefined],
    ['http://localhost:5175/', true, 'http://localhost:5180/'],
  ])('denies an untrusted main window URL %s', (url, isDev, startUrl) => {
    const { webContents, check, details } = setup(url, isDev, startUrl);
    expect(check(webContents, RendererPermission.ClipboardRead, url, details)).toBe(false);
  });

  test('allows hash navigation without accepting a different document', () => {
    const { webContents, check, details } = setup(APP_URL + '#/chat');
    expect(check(webContents, RendererPermission.ClipboardRead, 'file://', {
      ...details, requestingUrl: APP_URL,
    })).toBe(true);
  });

  test('keeps unrelated permissions denied', () => {
    const { webContents, request, check, details } = setup();
    const callback = vi.fn();
    expect(check(webContents, 'geolocation', 'file://', details)).toBe(false);
    request(webContents, 'geolocation', callback, details);
    expect(callback).toHaveBeenCalledExactlyOnceWith(false);
  });

  test('preserves the microphone request flow', async () => {
    const { webContents, request, check, details } = setup();
    const callback = vi.fn();
    expect(check(webContents, RendererPermission.Media, 'file://', {
      ...details, mediaType: 'audio',
    })).toBe(false);
    request(webContents, RendererPermission.Media, callback, { ...details, mediaTypes: ['audio'] });
    await Promise.resolve();
    expect(callback).toHaveBeenCalledExactlyOnceWith(true);
  });

  test('does not grant camera requests', () => {
    const { webContents, request, details } = setup();
    const callback = vi.fn();
    request(webContents, RendererPermission.Media, callback, { ...details, mediaTypes: ['video'] });
    expect(callback).toHaveBeenCalledExactlyOnceWith(false);
  });
});
