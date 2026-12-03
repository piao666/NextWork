// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { BrandMigrationPhase, type BrandMigrationState } from '../../shared/branding/migration';
import { BrandMigrationPage } from './BrandMigrationPage';

vi.mock('../services/quickAction', () => ({ quickActionService: { getLocalizedActions: async () => [] } }));
vi.mock('../services/i18n', () => ({ i18nService: { setLanguage: vi.fn(), t: (key: string) => key } }));
let root: Root;
let container: HTMLDivElement;
let notify: (state: BrandMigrationState) => void;
let initial: (state: BrandMigrationState) => void;
const onReady = vi.fn(async () => {});
const unsubscribe = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  onReady.mockImplementation(async () => {});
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount() { await act(() => root.render(createElement(BrandMigrationPage, { onReady }))); }

test('shows the conversation home under a transparent overlay until the app is ready', async () => {
  await mount();
  const overlay = container.querySelector('[data-brand-migration-overlay="true"]');
  expect(overlay).not.toBeNull();
  // Transparent dim only: the home page must stay visible, no opaque dialog card.
  expect(overlay!.className).toContain('bg-black/[0.05]');
  expect(overlay!.className).not.toContain('backdrop-blur-sm');
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  expect(container.querySelector('[role="status"]')).not.toBeNull();
  // A faithful read-only home shell, so it looks like the app page rather than a window.
  expect(container.textContent).toContain('coworkHomeQuestion');
  expect(container.textContent).toContain('coworkPlaceholder');
  expect(container.textContent).toContain('newChat');
  expect(container.querySelector('[aria-label="settings"]')).not.toBeNull();
  expect(container.querySelector('[data-brand-migration-home]')?.hasAttribute('inert')).toBe(true);
  expect(container.querySelector('[data-onboarding-target="home-prompt"]')).not.toBeNull();
  expect(container.textContent).toContain('workshopTitle');
  expect(container.textContent).toContain('mediaImageModels');
  expect(container.textContent).toContain('noFolderSelected');
  expect(onReady).not.toHaveBeenCalled();

  await act(() => notify({ phase: BrandMigrationPhase.Initializing }));
  expect(container.querySelector('[data-brand-migration-overlay="true"]')).not.toBeNull();
  expect(container.textContent).toContain('brandMigrationInitializing');
  expect(onReady).not.toHaveBeenCalled();

  await act(() => notify({ phase: BrandMigrationPhase.Ready }));
  await act(() => notify({ phase: BrandMigrationPhase.Ready }));
  expect(onReady).toHaveBeenCalledTimes(1);
});

test('failed migration stays blocked and offers an exit instead of a native error dialog', async () => {
  await mount();
  await act(() => notify({ phase: BrandMigrationPhase.Failed, diagnosticPath: 'fixture.log' }));
  expect(container.textContent).toContain('fixture.log');
  expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
  expect(container.querySelector('[data-brand-migration-overlay="true"]')).not.toBeNull();
  expect(onReady).not.toHaveBeenCalled();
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
  const api = new Proxy({ platform }, { get: (target, key) => key === 'platform' ? target.platform : new Proxy(invoke, { get: () => invoke }) });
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
  expect(home.querySelector('[data-skin-app-titlebar]') !== null).toBe(platform === 'win32');
});

test('renderer load failure keeps the home locked and shows the exit action', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  onReady.mockRejectedValueOnce(new Error('Failed to load renderer'));
  await mount();
  await act(() => notify({ phase: BrandMigrationPhase.Ready }));
  expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
  expect(container.querySelector('[data-brand-migration-home]')?.hasAttribute('inert')).toBe(true);
  expect(onReady).toHaveBeenCalledOnce();
});
