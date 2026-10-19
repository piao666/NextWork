import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { SkinPreferredAppearance } from '../../shared/skin/constants';
import { themeService } from './theme';

// Mock configService before the module under test resolves it
vi.mock('./config', () => ({
  configService: {
    getConfig: vi.fn(() => ({
      theme: 'light',
      themeId: 'classic-light',
    })),
    updateConfig: vi.fn(() => Promise.resolve()),
  },
}));

afterEach(() => {
  themeService.setTheme('classic-light');
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => undefined,
  });
});

describe('AI skin theme binding resolution', () => {
  test('keeps a valid exact binding instead of following later default changes', () => {
    themeService.setTheme('sakura');

    expect(themeService.resolveSkinThemeId(
      'ocean',
      SkinPreferredAppearance.Dark,
    )).toBe('ocean');
  });

  test('uses the current default theme when it matches an upgraded skin', () => {
    themeService.setTheme('sakura');

    expect(themeService.resolveSkinThemeId(
      undefined,
      SkinPreferredAppearance.Light,
    )).toBe('sakura');
  });

  test('uses a deterministic compatible theme when the default appearance differs', () => {
    themeService.setTheme('sakura');

    expect(themeService.resolveSkinThemeId(
      undefined,
      SkinPreferredAppearance.Dark,
    )).toBe('classic-dark');
  });

  test('falls back safely when a previously bound theme no longer exists', () => {
    themeService.setTheme('midnight');

    expect(themeService.resolveSkinThemeId(
      'removed-theme',
      SkinPreferredAppearance.Dark,
    )).toBe('midnight');
  });
});

describe('initialize() skin-driven theme preservation', () => {
  const stubInitGlobals = () => {
    const classList = {
      add: vi.fn(),
      remove: vi.fn(),
      toggle: vi.fn(),
    };
    vi.stubGlobal('document', {
      documentElement: { dataset: {}, classList },
    });
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false, addEventListener: vi.fn() }),
    });
  };

  test('keeps skin-driven dark theme when config is light', async () => {
    stubInitGlobals();
    // Simulate applyPersistedThemeNow() pinning a dark skin theme
    await (themeService as any).manager.setTheme('classic-dark');

    (themeService as any).initialized = false;
    themeService.initialize();

    expect(themeService.getThemeId()).toBe('classic-dark');
  });

  test('applies config theme when appearance matches current theme', async () => {
    const { configService } = await import('./config');
    (configService.getConfig as ReturnType<typeof vi.fn>).mockReturnValue({
      theme: 'dark',
      themeId: 'midnight',
    });

    stubInitGlobals();
    await (themeService as any).manager.setTheme('classic-dark');
    (themeService as any).initialized = false;

    themeService.initialize();

    // Appearance matches (dark=dark), so config theme is applied
    expect(themeService.getThemeId()).toBe('midnight');
  });
});

describe('applyPersistedThemeNow (first-frame pre-paint theme pin)', () => {
  let rootEl: {
    dataset: Record<string, string>;
    classList: { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn>; toggle: ReturnType<typeof vi.fn> };
  };

  const stubBrowserGlobals = (search: string, stored: Record<string, string>): void => {
    const dataset: Record<string, string> = {};
    rootEl = {
      dataset,
      classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
    };
    vi.stubGlobal('document', { documentElement: rootEl });
    vi.stubGlobal('window', {
      location: { search },
      matchMedia: () => ({ matches: false }),
    });
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored[key] ?? null,
      setItem: vi.fn(),
    });
  };

  const pin = (): string | undefined => rootEl.dataset.theme;

  test('injected dark theme (first open, empty localStorage) pins a dark theme', () => {
    stubBrowserGlobals('?theme=dark', {});

    themeService.applyPersistedThemeNow();

    expect(pin()).toMatch(/-dark$/);
    expect(rootEl.classList.add).toHaveBeenCalledWith('dark');
  });

  test('injected light theme pins a light theme', () => {
    stubBrowserGlobals('?theme=light', {});

    themeService.applyPersistedThemeNow();

    expect(pin()).toMatch(/-light$/);
  });

  test('persisted appearance wins over the injected URL theme', () => {
    stubBrowserGlobals('?theme=dark', { 'lobster-theme-appearance': 'light' });

    themeService.applyPersistedThemeNow();

    expect(pin()).toMatch(/-light$/);
  });

  test('stored theme id wins over appearance and injection', () => {
    stubBrowserGlobals('?theme=light', { 'lobster-theme-id': 'classic-dark' });

    themeService.applyPersistedThemeNow();

    expect(pin()).toBe('classic-dark');
  });

  test('falls back to light when nothing is injected or stored (no media query in test env)', () => {
    stubBrowserGlobals('', {});

    themeService.applyPersistedThemeNow();

    expect(pin()).toMatch(/-light$/);
  });
});