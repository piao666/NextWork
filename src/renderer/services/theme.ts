import type { SkinPreferredAppearance } from '../../shared/skin/constants';
import type { ThemeDefinition } from '../theme';
import { allThemes, ThemeManager } from '../theme';
import { THEME_APPEARANCE_STORAGE_KEY } from '../theme/engine/theme-manager';
import { configService } from './config';

export type ThemeMode = 'light' | 'dark' | 'system';
type ThemeAppearance = Exclude<ThemeMode, 'system'>;

export interface ThemeSelection {
  mode: ThemeMode;
  themeId: string;
}

export const ThemeServiceEvent = {
  DefaultChanged: 'lobster-default-theme-changed',
} as const;

export type ThemeDefaultChangedDetail = ThemeSelection;

const THEME_ID_STORAGE_KEY = 'lobster-theme-id';
const DEFAULT_THEME_ID = 'classic-light';

/**
 * 主题重置取证（2026-11-20）：统一 [ThemeDiag] 前缀并转发进 main-*.log，
 * 纯 console.log 不保证落盘。转发失败静默（仅取证，不影响行为）。
 */
const themeDiagLog = (message: string): void => {
  console.log(message);
  try {
    window.electron?.log?.fromRenderer?.('info', 'ThemeDiag', message);
  } catch { /* best-effort diagnostics only */ }
};

const isThemeMode = (value: string): value is ThemeMode => (
  value === 'light' || value === 'dark' || value === 'system'
);

class ThemeService {
  private mediaQuery: MediaQueryList | null = null;
  private currentTheme: ThemeMode = 'system';
  private defaultThemeId = DEFAULT_THEME_ID;
  private activeSkinThemeId: string | null = null;
  private initialized = false;
  private mediaQueryListener: ((event: MediaQueryListEvent) => void) | null = null;
  private manager: ThemeManager;

  constructor() {
    if (typeof window !== 'undefined') {
      this.mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    }
    this.manager = new ThemeManager(allThemes, {
      storageKey: THEME_ID_STORAGE_KEY,
      defaultTheme: DEFAULT_THEME_ID,
      followSystem: false,
    });
  }

  initialize(): void {
    if (this.initialized) {
      return;
    }
    this.initialized = true;

    try {
      const config = configService.getConfig();
      const mode = isThemeMode(config.theme) ? config.theme : 'system';
      const appearance = this.resolveModeAppearance(mode);

      this.currentTheme = mode;
      this.defaultThemeId = config.themeId ?? this.readLegacyThemeId() ?? DEFAULT_THEME_ID;
      this.activeSkinThemeId = null;

      // applyPersistedThemeNow() may have already pinned a skin-driven theme
      // whose appearance differs from config (e.g. skin=dark, config=light).
      // Don't overwrite it — the skin sync later will reconcile.
      const currentManagerTheme = this.manager.getTheme();
      const isSkinDriven =
        currentManagerTheme && currentManagerTheme.meta.appearance !== appearance;

      // 主题重置取证：config 侧的权威值 vs 启动时实际在用的主题。
      // 若 config.theme=dark 但 managerTheme 是浅色，即为「读取正常但应用
      // 被跳过/洗掉」；若 config.theme 本身已是 system/light，配合主进程
      // transition 日志回溯是被谁改的。
      themeDiagLog(
        `[ThemeDiag] initialize: config.theme=${config.theme} config.themeId=${config.themeId ?? '(absent)'}`
        + ` storageThemeId=${this.readLegacyThemeId() ?? '(absent)'} appearance=${appearance}`
        + ` skinDriven=${String(Boolean(isSkinDriven))} managerTheme=${currentManagerTheme?.meta.id ?? '(none)'}`,
      );

      if (!isSkinDriven) {
        const target = this.resolveThemeForAppearance(appearance, this.defaultThemeId);
        this.defaultThemeId = target?.meta.id ?? DEFAULT_THEME_ID;
        if (target) {
          void this.manager.setTheme(target.meta.id);
          if (config.themeId !== target.meta.id) {
            void configService.updateConfig({ themeId: target.meta.id }).catch((error) => {
              console.warn('[ThemeService] Failed to persist the migrated default theme id', error);
            });
          }
        }
      }

      if (this.mediaQuery) {
        this.mediaQueryListener = (event) => {
          if (this.currentTheme !== 'system' || this.activeSkinThemeId) {
            return;
          }
          void this.applySystemAppearance(event.matches ? 'dark' : 'light').catch((error) => {
            console.error('[ThemeService] Failed to follow the system appearance', error);
          });
        };
        this.mediaQuery.addEventListener('change', this.mediaQueryListener);
      }
    } catch (error) {
      console.error('[ThemeService] Failed to initialize theme', error);
      this.setTheme('system');
    }
  }

  setTheme(theme: ThemeMode | string): void {
    if (isThemeMode(theme)) {
      const target = this.resolveThemeForAppearance(
        this.resolveModeAppearance(theme),
        this.defaultThemeId,
      );
      this.currentTheme = theme;
      this.activeSkinThemeId = null;
      if (target) {
        this.defaultThemeId = target.meta.id;
        void this.manager.setTheme(target.meta.id);
      }
      return;
    }

    const target = this.getThemeDefinition(theme);
    if (!target) return;
    this.currentTheme = target.meta.appearance;
    this.defaultThemeId = target.meta.id;
    this.activeSkinThemeId = null;
    void this.manager.setTheme(target.meta.id);
  }

  getTheme(): ThemeMode {
    return this.currentTheme;
  }

  getThemeId(): string {
    return this.manager.getThemeId();
  }

  getDefaultThemeId(): string {
    return this.defaultThemeId;
  }

  getDefaultSelection(): ThemeSelection {
    return {
      mode: this.currentTheme,
      themeId: this.defaultThemeId,
    };
  }

  getAllThemes(): ThemeDefinition[] {
    return this.manager.getAllThemes();
  }

  getEffectiveTheme(): ThemeAppearance {
    return this.manager.getTheme()?.meta.appearance ?? 'light';
  }

  /**
   * Synchronously apply the persisted appearance + theme id BEFORE React's first
   * paint. Without this, everything renders for several hundred ms with the
   * light CSS-variable fallback (`:root` in themes.css) because `data-theme` is
   * only set later by initialize(), which first awaits configService.init +
   * enterprise.getConfig. That late light→dark variable flip repaints the whole
   * screen — a visible ~1s flicker that ONLY dark users see (light→light is
   * invisible). apply() is idempotent, so initialize() reconciling with the
   * authoritative config afterwards is a no-op in the common case.
   *
   * index.html's pre-React splash already adds the `dark`/`light` class from the
   * same storage key; this call additionally pins `data-theme` (→ CSS variables)
   * so the first React frame is already fully dark.
   *
   * IMPORTANT: also pin when localStorage has NO theme id yet (first open /
   * after a reinstall wiped the renderer storage but config restored the dark
   * theme). The persisted `dark`/`light` appearance key — or matchMedia when even
   * that is absent — selects a same-appearance theme as a pre-paint stand-in.
   * initialize() reconciles the exact config theme (themeId) right after, but
   * the appearance is already correct on frame one, so there is no light flash
   * in the configService.init() window.
   */
  applyPersistedThemeNow(): void {
    try {
      if (typeof document === 'undefined' || typeof localStorage === 'undefined') {
        return;
      }
      const root = document.documentElement;
      const storedAppearance = localStorage.getItem(THEME_APPEARANCE_STORAGE_KEY);
      // 首开时 localStorage 尚未写入：主进程已在 URL 注入 config 主题
      //（getInitialTheme，见 main.ts withInitialThemeQuery / loadFile query），
      // 这里优先取它，让第一个 React 帧与窗口底色/splash 一致，
      // 而不是退回系统配色（系统浅色 + config 深色会闪成浅色）。
      const injected =
        new URLSearchParams(window.location.search).get('theme');
      const appearance =
        storedAppearance === 'dark' || storedAppearance === 'light'
          ? storedAppearance
          : injected === 'dark' || injected === 'light'
            ? injected
            : (this.mediaQuery?.matches ? 'dark' : 'light');
      const themeId = localStorage.getItem(THEME_ID_STORAGE_KEY);
      const target =
        (themeId ? this.getThemeDefinition(themeId) : undefined)
        ?? allThemes.find(theme => theme.meta.appearance === appearance);
      // 主题重置取证：首帧预钉的决策依据。若 storedAppearance/injected 与
      // config.theme（见 initialize 日志）矛盾，即坐实首帧误钉（嫌疑③）。
      themeDiagLog(
        `[ThemeDiag] applyPersistedThemeNow: storedAppearance=${storedAppearance ?? '(absent)'}`
        + ` injected=${injected ?? '(absent)'} resolvedAppearance=${appearance}`
        + ` storageThemeId=${themeId ?? '(absent)'} target=${target?.meta.id ?? '(none)'}`,
      );
      if (target && root.dataset.theme !== target.meta.id) {
        // setTheme() applies synchronously (the await only guards storage.set)
        // and derives html class + appearance from the theme's own meta.
        void this.manager.setTheme(target.meta.id);
        return;
      }
      // No resolvable theme this early (shouldn't happen): at least keep the
      // appearance class in sync with the index.html splash.
      root.classList.toggle('dark', appearance === 'dark');
      root.classList.toggle('light', appearance === 'light');
    } catch {
      // Best-effort preview only; initialize() reconciles from config later.
    }
  }

  async selectDefaultThemeMode(mode: ThemeMode): Promise<ThemeSelection> {
    const target = this.resolveThemeForAppearance(
      this.resolveModeAppearance(mode),
      this.defaultThemeId,
    );
    if (!target) {
      throw new Error(`No theme is available for mode "${mode}"`);
    }
    return this.persistAndApplyDefaultSelection({
      mode,
      themeId: target.meta.id,
    });
  }

  async selectDefaultThemeById(themeId: string): Promise<ThemeSelection> {
    const target = this.getThemeDefinition(themeId);
    if (!target) {
      throw new Error(`Unknown theme id "${themeId}"`);
    }
    return this.persistAndApplyDefaultSelection({
      mode: target.meta.appearance,
      themeId: target.meta.id,
    });
  }

  async applySkinTheme(themeId: string): Promise<void> {
    const target = this.getThemeDefinition(themeId);
    if (!target) {
      throw new Error(`Unknown skin theme id "${themeId}"`);
    }
    this.activeSkinThemeId = target.meta.id;
    await this.manager.setTheme(target.meta.id);
  }

  async restoreDefaultTheme(): Promise<ThemeSelection> {
    const target = this.resolveThemeForAppearance(
      this.resolveModeAppearance(this.currentTheme),
      this.defaultThemeId,
    );
    if (!target) {
      throw new Error(`No theme is available for mode "${this.currentTheme}"`);
    }

    this.activeSkinThemeId = null;
    this.defaultThemeId = target.meta.id;
    await this.manager.setTheme(target.meta.id);

    const config = configService.getConfig();
    if (config.theme !== this.currentTheme || config.themeId !== target.meta.id) {
      await configService.updateConfig({
        theme: this.currentTheme,
        themeId: target.meta.id,
      });
    }
    this.dispatchDefaultChanged();
    return this.getDefaultSelection();
  }

  resolveSkinThemeId(
    boundThemeId: string | undefined,
    preferredAppearance: SkinPreferredAppearance | undefined,
  ): string {
    const boundTheme = boundThemeId
      ? this.getThemeDefinition(boundThemeId)
      : undefined;
    if (
      boundTheme
      && (!preferredAppearance || boundTheme.meta.appearance === preferredAppearance)
    ) {
      return boundTheme.meta.id;
    }

    const defaultTheme = this.getThemeDefinition(this.defaultThemeId);
    if (
      defaultTheme
      && (!preferredAppearance || defaultTheme.meta.appearance === preferredAppearance)
    ) {
      return defaultTheme.meta.id;
    }

    if (preferredAppearance) {
      const compatibleTheme = this.resolveThemeForAppearance(preferredAppearance);
      if (compatibleTheme) return compatibleTheme.meta.id;
    }

    return defaultTheme?.meta.id ?? allThemes[0]?.meta.id ?? DEFAULT_THEME_ID;
  }

  private async persistAndApplyDefaultSelection(
    selection: ThemeSelection,
  ): Promise<ThemeSelection> {
    const previousSelection = this.getDefaultSelection();
    const previousEffectiveThemeId = this.manager.getThemeId();
    const previousSkinThemeId = this.activeSkinThemeId;

    try {
      await configService.updateConfig({
        theme: selection.mode,
        themeId: selection.themeId,
      });
      this.currentTheme = selection.mode;
      this.defaultThemeId = selection.themeId;
      this.activeSkinThemeId = null;
      await this.manager.setTheme(selection.themeId);
    } catch (error) {
      this.currentTheme = previousSelection.mode;
      this.defaultThemeId = previousSelection.themeId;
      this.activeSkinThemeId = previousSkinThemeId;
      await this.manager.setTheme(previousEffectiveThemeId).catch(() => undefined);
      throw error;
    }

    this.dispatchDefaultChanged();
    return this.getDefaultSelection();
  }

  private async applySystemAppearance(appearance: ThemeAppearance): Promise<void> {
    const target = this.resolveThemeForAppearance(appearance, this.defaultThemeId);
    if (!target) return;

    this.defaultThemeId = target.meta.id;
    await configService.updateConfig({
      theme: 'system',
      themeId: target.meta.id,
    });
    await this.manager.setTheme(target.meta.id);
    this.dispatchDefaultChanged();
  }

  private resolveModeAppearance(mode: ThemeMode): ThemeAppearance {
    if (mode === 'system') {
      return this.mediaQuery?.matches ? 'dark' : 'light';
    }
    return mode;
  }

  private resolveThemeForAppearance(
    appearance: ThemeAppearance,
    preferredThemeId?: string,
  ): ThemeDefinition | undefined {
    const preferredTheme = preferredThemeId
      ? this.getThemeDefinition(preferredThemeId)
      : undefined;
    if (preferredTheme?.meta.appearance === appearance) {
      return preferredTheme;
    }
    return allThemes.find(theme => theme.meta.appearance === appearance);
  }

  private getThemeDefinition(themeId: string): ThemeDefinition | undefined {
    return allThemes.find(theme => theme.meta.id === themeId);
  }

  private readLegacyThemeId(): string | undefined {
    try {
      return typeof localStorage === 'undefined'
        ? undefined
        : localStorage.getItem(THEME_ID_STORAGE_KEY) ?? undefined;
    } catch {
      return undefined;
    }
  }

  private dispatchDefaultChanged(): void {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent<ThemeDefaultChangedDetail>(
      ThemeServiceEvent.DefaultChanged,
      { detail: this.getDefaultSelection() },
    ));
  }
}

export const themeService = new ThemeService();
