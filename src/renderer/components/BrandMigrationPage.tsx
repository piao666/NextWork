import { useEffect, useState } from 'react';

import { BrandMigrationPhase, type BrandMigrationState, mergeBrandMigrationState } from '../../shared/branding/migration';
import { i18nService, type LanguageType } from '../services/i18n';
import { quickActionService } from '../services/quickAction';
import type { LocalizedQuickAction } from '../types/quickAction';
import { DEFAULT_SIDEBAR_WIDTH } from './agentSidebar/constants';
import { BrandMigrationPanel } from './BrandMigrationPanel';
import { CoworkHomeActions, CoworkHomeContent } from './cowork/CoworkHomeContent';
import { CoworkHomeHeader } from './cowork/CoworkHomeHeader';
import QuickActionBar from './quick-actions/QuickActionBar';
import { SidebarView } from './SidebarView';
import WindowsAppTitleBar from './window/WindowsAppTitleBar';

const noop = () => {};
// WindowsAppTitleBar and CoworkHomeHeader are h-16 on every platform.
const TITLE_BAR_HEIGHT = 64;

export function BrandMigrationPage({ onReady }: { onReady: () => Promise<() => void> }) {
  const [state, setState] = useState<BrandMigrationState>({ phase: BrandMigrationPhase.Migrating });
  useState<LanguageType>(() => {
    const hint = localStorage.getItem('lobster-language');
    const initialLanguage = hint === 'en' || hint === 'zh' ? hint : navigator.language.startsWith('zh') ? 'zh' : 'en';
    i18nService.setLanguage(initialLanguage, { persist: false });
    return initialLanguage;
  });
  const [quickActions, setQuickActions] = useState<LocalizedQuickAction[]>([]);
  useEffect(() => {
    // Bundled JSON only; no database, Redux, auth or runtime initialization.
    let disposed = false;
    void quickActionService.getLocalizedActions().then(actions => {
      if (!disposed) setQuickActions(actions);
    }).catch(error => console.warn('[BrandMigration] Failed to load bundled quick actions', error));
    return () => { disposed = true; };
  }, []);
  const t = (key: string) => i18nService.t(key);
  useEffect(() => {
    let disposed = false;
    let received = false;
    let loading = false;
    let failed = false;
    let paintFrame = 0;
    const fail = (error: unknown) => {
      console.error('[BrandMigration] Application renderer failed to load', error);
      failed = true;
      if (!disposed) setState(previous => ({ ...previous, phase: BrandMigrationPhase.Failed }));
    };
    const update = (next: BrandMigrationState) => {
      if (disposed || failed) return;
      if (next.phase === BrandMigrationPhase.Ready) {
        if (loading) return;
        loading = true;
        setState(previous => {
          const current = mergeBrandMigrationState(previous, next);
          const progress = current.progress;
          return {
            ...current, phase: BrandMigrationPhase.Initializing,
            // The main process is ready; renderer module preparation is still pending.
            progress: progress ? { ...progress, work: { ...progress.work,
              completedUnits: Math.min(progress.work.totalUnits - 1, progress.work.completedUnits + 1),
            } } : undefined,
          };
        });
        void onReady().then(mount => {
          if (disposed || failed) return;
          setState(previous => ({ ...previous, phase: BrandMigrationPhase.Ready }));
          // Paint the confirmed 100% before replacing this shell. These frames
          // only order rendering; they never advance the migration percentage.
          paintFrame = requestAnimationFrame(() => {
            paintFrame = requestAnimationFrame(() => {
              if (disposed || failed) return;
              try { mount(); } catch (error) { fail(error); }
            });
          });
        }).catch(fail);
      } else if (!loading || next.phase === BrandMigrationPhase.Failed) {
        failed = next.phase === BrandMigrationPhase.Failed;
        setState(previous => mergeBrandMigrationState(previous, next));
      }
    };
    const unsubscribe = window.konikoniMigration.onChanged(next => { received = true; update(next); });
    void window.konikoniMigration.getState().then(next => {
      if (!received) update(next);
    }).catch(error => {
      console.error('[BrandMigration] Failed to read migration state', error);
      update({ phase: BrandMigrationPhase.Failed });
    });
    return () => { disposed = true; cancelAnimationFrame(paintFrame); unsubscribe(); };
  }, [onReady]);
  const failed = state.phase === BrandMigrationPhase.Failed;
  // theme-preset.js only sets the appearance class. Scope the corresponding CSS
  // variables to this shell until the real app can safely initialize its theme.
  const theme = document.documentElement.dataset.theme
    || (document.documentElement.classList.contains('dark') ? 'classic-dark' : 'classic-light');
  return (
    <div data-theme={theme} className="app-shell relative flex h-screen flex-col overflow-hidden bg-surface-raised text-text-primary">
      {/* The title bar stays outside the locked shell: it is the only way to
          move or minimize the frameless window while migration is running.
          Its business buttons stay inert; only the window controls respond. */}
      {window.electron?.platform === 'win32' && (
        <div
          onClickCapture={event => {
            const target = event.target;
            if (!(target instanceof Element) || !target.closest('[data-skin-app-titlebar-sidebar]')) return;
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <WindowsAppTitleBar startupLocked isOverlayActive onToggleSidebar={noop} onNewChat={noop} sidebarToggleLabel={t('collapse')} newChatLabel={t('newChat')} />
        </div>
      )}
      <div
        data-brand-migration-home="true"
        ref={element => { element?.setAttribute('inert', ''); }}
        aria-hidden="true"
        className="flex min-h-0 flex-1 flex-col"
        onClickCapture={event => { event.preventDefault(); event.stopPropagation(); }}
        onKeyDownCapture={event => { event.preventDefault(); event.stopPropagation(); }}
        onDropCapture={event => { event.preventDefault(); event.stopPropagation(); }}
        onDragOverCapture={event => { event.preventDefault(); event.stopPropagation(); }}
      >
        <div className="relative flex flex-1 min-h-0 overflow-hidden">
          <SidebarView platform={window.electron?.platform} />
          <div className="flex-1 min-w-0">
            <div data-skin-cowork-frame="true" className="relative h-full min-h-0 rounded-xl border border-border bg-white dark:bg-[#0F1117] overflow-hidden">
              <div data-skin-cowork="true" className="relative flex-1 flex flex-col bg-surface dark:bg-background h-full">
                <CoworkHomeHeader />
                <CoworkHomeContent actions={<CoworkHomeActions><QuickActionBar actions={quickActions} onActionSelect={noop} /></CoworkHomeActions>} />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Keep the actual home shell locked underneath. Only the right content
          area is covered by the migration panel; no substitute sidebar/page.
          The overlay starts below the title bar: Electron resolves app-region
          from the topmost element, so covering it would remove window dragging. */}
      <div
        data-brand-migration-overlay="true"
        className="non-draggable absolute bottom-0 left-0 right-0 z-[10050] flex items-center justify-center p-6"
        style={{ top: TITLE_BAR_HEIGHT }}
        aria-busy={!failed}
      >
        {failed ? (
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="migration-title"
            aria-describedby="migration-description"
            className="w-full max-w-lg rounded-2xl bg-surface-raised p-8 text-center shadow-2xl"
          >
            <h2 id="migration-title" className="text-xl font-semibold">{t('brandMigrationFailedTitle')}</h2>
            <p id="migration-description" role="alert" className="mt-4 text-sm leading-7 opacity-70">
              {t('brandMigrationFailedBody')}
            </p>
            {state.diagnosticPath && <p className="mt-4 text-xs break-all opacity-60">{t('brandMigrationDiagnostic')}: {state.diagnosticPath}</p>}
            <button autoFocus type="button" onClick={() => window.konikoniMigration.exit()} className="mt-6 rounded-lg bg-purple-600 px-5 py-2 text-white">
              {t('brandMigrationExit')}
            </button>
          </section>
        ) : (
          <div
            data-brand-migration-panel-region="true"
            className="absolute bottom-0 right-0 py-2 pr-2"
            style={{ left: DEFAULT_SIDEBAR_WIDTH, top: 0 }}
          >
            <div className="flex h-full items-center justify-center overflow-y-auto rounded-2xl bg-white px-4 dark:bg-[#0F1117]">
              <BrandMigrationPanel state={state} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}