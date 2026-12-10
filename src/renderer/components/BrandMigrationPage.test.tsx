// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
  BrandMigrationPhase,
  BrandMigrationScope,
  type BrandMigrationState,
  BrandMigrationStep,
} from '../../shared/branding/migration';
import { BrandMigrationPage } from './BrandMigrationPage';

vi.mock('../services/quickAction', () => ({ quickActionService: { getLocalizedActions: async () => [] } }));
vi.mock('../services/i18n', () => ({
  i18nService: { setLanguage: vi.fn(), getLanguage: () => 'zh', t: (key: string) => key },
}));

let root: Root;
let container: HTMLDivElement;
let notify: (state: BrandMigrationState) => void;
let initial: (state: BrandMigrationState) => void;
const mountApp = vi.fn();
const onReady = vi.fn<() => Promise<() => void>>(async () => mountApp);
const unsubscribe = vi.fn();
let frames: Map<number, FrameRequestCallback>;
let frameId = 0;

beforeEach(() => {
  vi.clearAllMocks();
  mountApp.mockReset();
  onReady.mockReset();
  onReady.mockImplementation(async () => mountApp);
  frames = new Map();
  frameId = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = ++frameId;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  window.konikoniMigration = {
    getState: () => new Promise(resolve => { initial = resolve; }),
    onChanged: callback => { notify = callback; return unsubscribe; },
    exit: vi.fn(),
  };
});

afterEach(async () => {
  await act(() => root.unmount());
  expect(unsubscribe).toHaveBeenCalledOnce();
  container.remove();
  Reflect.deleteProperty(window, 'electron');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(() => root.render(createElement(BrandMigrationPage, { onReady })));
}

function progressState(completedUnits: number, totalUnits: number): BrandMigrationState {
  return {
    phase: BrandMigrationPhase.Migrating,
    progress: {
      step: BrandMigrationStep.Copying,
      scope: BrandMigrationScope.Profile,
      completedBytes: 0,
      totalBytes: 0,
      work: { completedUnits, totalUnits },
    },
  };
}

function percentText(): string | null {
  return container.querySelector('[data-brand-migration-percent]')?.textContent ?? null;
}

function ariaValue(): string | null {
  return container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow') ?? null;
}

async function settle() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

async function runFrames() {
  while (frames.size > 0) {
    const callbacks = [...frames.values()];
    frames.clear();
    await act(() => { callbacks.forEach(callback => callback(0)); });
  }
}

test('renders the migration panel inside the real Home shell while migrating', async () => {
  await mount();
  const overlay = container.querySelector('[data-brand-migration-overlay="true"]');
  expect(overlay).not.toBeNull();
  // Only the right content area is covered; no dimming or blur over the home shell.
  expect(overlay!.className).not.toContain('bg-black/');
  expect(overlay!.className).not.toContain('backdrop-blur');

  const panel = container.querySelector('[data-brand-migration-panel="true"]');
  expect(panel).not.toBeNull();
  expect(panel!.querySelector('img')?.getAttribute('src')).toContain('common/loading-update.png');
  expect(panel!.querySelector('img')?.className).toContain('h-[168px] w-[200px]');
  expect(panel!.querySelector('h2')?.className).toContain('text-[20px]');
  expect(panel!.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('0');
  expect(panel!.textContent).toContain('brandMigrationScanning');
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();

  // The genuine home shell stays rendered and locked underneath.
  expect(container.textContent).toContain('coworkHomeQuestion');
  expect(container.querySelector('[data-brand-migration-home]')?.hasAttribute('inert')).toBe(true);
  expect(onReady).not.toHaveBeenCalled();
  expect(mountApp).not.toHaveBeenCalled();
});

test('keeps progress below 100 until the renderer is ready, then shows 100', async () => {
  await mount();
  await act(() => notify(progressState(1, 4)));
  expect(ariaValue()).toBe('25');
  expect(percentText()).toBe('25%');
  expect(container.querySelector<HTMLElement>('.brand-migration-bar')?.style.width).toBe('25%');

  await act(() => notify(progressState(3, 4)));
  expect(ariaValue()).toBe('75');

  // A stage pulse without new work must not reset completed progress.
  await act(() => notify({ phase: BrandMigrationPhase.Migrating }));
  expect(ariaValue()).toBe('75');

  // Even a fully counted ledger stays under 100 until readiness is confirmed.
  await act(() => notify(progressState(4, 4)));
  expect(ariaValue()).toBe('99');

  await act(() => notify({ phase: BrandMigrationPhase.Ready }));
  await settle();
  expect(onReady).toHaveBeenCalledOnce();
  expect(ariaValue()).toBe('100');
  expect(percentText()).toBe('100%');
  expect(mountApp).not.toHaveBeenCalled();

  await runFrames();
  expect(mountApp).toHaveBeenCalledOnce();
});

test('duplicate Ready notifications mount the app only once', async () => {
  await mount();
  await act(() => notify({ phase: BrandMigrationPhase.Ready }));
  await act(() => notify({ phase: BrandMigrationPhase.Ready }));
  await settle();
  expect(onReady).toHaveBeenCalledOnce();
  await runFrames();
  expect(mountApp).toHaveBeenCalledOnce();
});

test('failed migration stays blocked and offers an exit instead of mounting the app', async () => {
  await mount();
  await act(() => notify({ phase: BrandMigrationPhase.Failed, diagnosticPath: 'fixture.log' }));
  expect(container.textContent).toContain('fixture.log');
  expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
  expect(container.querySelector('[data-brand-migration-overlay="true"]')).not.toBeNull();
  expect(container.querySelector('[data-brand-migration-home]')?.hasAttribute('inert')).toBe(true);
  expect(onReady).not.toHaveBeenCalled();
  expect(mountApp).not.toHaveBeenCalled();
  await act(() => container.querySelector<HTMLButtonElement>('[role="alertdialog"] button')!.click());
  expect(window.konikoniMigration.exit).toHaveBeenCalledOnce();
});

test('a late initial state query cannot overwrite a more recent event', async () => {
  await mount();
  await act(() => notify({ phase: BrandMigrationPhase.Failed }));
  await act(() => initial({ phase: BrandMigrationPhase.Migrating }));
  expect(container.textContent).toContain('brandMigrationFailedTitle');
  expect(onReady).not.toHaveBeenCalled();
});

test.each(['win32', 'darwin'])('locks the actual home without business IPC on %s', async (platform) => {
  const invoke = vi.fn(() => { throw new Error('Unexpected startup IPC'); });
  const api = new Proxy({ platform }, {
    get: (target, key) => key === 'platform'
      ? target.platform
      : new Proxy(invoke, { get: () => invoke }),
  });
  vi.stubGlobal('electron', undefined);
  Object.defineProperty(window, 'electron', { configurable: true, value: api });
  await mount();
  const home = container.querySelector<HTMLElement>('[data-brand-migration-home]')!;
  expect(home.hasAttribute('inert')).toBe(true);
  expect(home.getAttribute('aria-hidden')).toBe('true');
  const newTask = home.querySelector<HTMLButtonElement>('[data-onboarding-target="new-task"]')!;
  const clicked = vi.fn();
  newTask.addEventListener('click', clicked);
  await act(() => newTask.click());
  expect(clicked).not.toHaveBeenCalled();
  for (const type of ['keydown', 'drop', 'dragover']) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    await act(() => newTask.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
  }
  expect(invoke).not.toHaveBeenCalled();
  // The title bar is rendered outside the inert shell so the window can be
  // moved and minimized; its business buttons are still blocked.
  const titleBar = container.querySelector<HTMLElement>('[data-skin-app-titlebar]');
  expect(titleBar !== null).toBe(platform === 'win32');
  if (titleBar) {
    expect(home.contains(titleBar)).toBe(false);
    const sidebarToggle = titleBar.querySelector<HTMLButtonElement>('[data-skin-app-titlebar-sidebar] button')!;
    const sidebarToggleClicked = vi.fn();
    sidebarToggle.addEventListener('click', sidebarToggleClicked);
    await act(() => sidebarToggle.click());
    expect(sidebarToggleClicked).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  }
});

test('window controls stay usable during migration while title bar business buttons stay locked', async () => {
  const minimize = vi.fn();
  const invoke = vi.fn(() => { throw new Error('Unexpected startup IPC'); });
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      platform: 'win32',
      window: { minimize, toggleMaximize: invoke, close: invoke, isMaximized: invoke, showSystemMenu: invoke, onStateChanged: invoke },
    },
  });
  await mount();

  const home = container.querySelector<HTMLElement>('[data-brand-migration-home]')!;
  const titleBar = container.querySelector<HTMLElement>('[data-skin-app-titlebar]')!;
  // A click inside the inert shell never reaches the control's onClick.
  expect(home.contains(titleBar)).toBe(false);

  const minimizeButton = titleBar.querySelector<HTMLButtonElement>('button[aria-label="Minimize"]')!;
  expect(minimizeButton.closest('[inert]')).toBeNull();
  await act(() => minimizeButton.click());
  expect(minimize).toHaveBeenCalledOnce();

  const newTask = titleBar.querySelector<HTMLButtonElement>('button[aria-label="newChat"]')!;
  const newTaskClicked = vi.fn();
  newTask.addEventListener('click', newTaskClicked);
  await act(() => newTask.click());
  expect(newTaskClicked).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
  expect(container.textContent).toContain('brandMigrationScanning');
  expect(container.querySelector('[data-brand-migration-home]')?.hasAttribute('inert')).toBe(true);
});

test('the migration overlay leaves the title bar draggable', async () => {
  Object.defineProperty(window, 'electron', { configurable: true, value: { platform: 'win32' } });
  await mount();
  const overlay = container.querySelector<HTMLElement>('[data-brand-migration-overlay="true"]')!;
  // Electron resolves app-region from the topmost element: an overlay that
  // reaches the title bar would swallow its drag region.
  expect(overlay.classList.contains('inset-0')).toBe(false);
  expect(overlay.style.top).toBe('64px');
  expect(container.querySelector<HTMLElement>('[data-brand-migration-panel-region]')?.style.top).toBe('0px');
});

test('renderer load failure keeps the home locked and shows the exit action', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  onReady.mockRejectedValueOnce(new Error('Failed to load renderer'));
  await mount();
  await act(() => notify({ phase: BrandMigrationPhase.Ready }));
  await settle();
  expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
  expect(container.querySelector('[data-brand-migration-home]')?.hasAttribute('inert')).toBe(true);
  expect(onReady).toHaveBeenCalledOnce();
  expect(mountApp).not.toHaveBeenCalled();
});
