import { useEffect, useState } from 'react';

import { BrandMigrationPhase, type BrandMigrationState } from '../../shared/branding/migration';
import { i18nService, type LanguageType } from '../services/i18n';
import { quickActionService } from '../services/quickAction';
import type { LocalizedQuickAction } from '../types/quickAction';
import { CoworkHomeActions, CoworkHomeContent } from './cowork/CoworkHomeContent';
import { CoworkHomeHeader } from './cowork/CoworkHomeHeader';
import QuickActionBar from './quick-actions/QuickActionBar';
import { SidebarView } from './SidebarView';
import WindowsAppTitleBar from './window/WindowsAppTitleBar';

const noop = () => {};

export function BrandMigrationPage({ onReady }: { onReady: () => Promise<void> }) {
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
    const update = (next: BrandMigrationState) => {
      if (disposed) return;
      if (next.phase === BrandMigrationPhase.Ready) {
        if (loading) return;
        loading = true;
        setState({ phase: BrandMigrationPhase.Initializing });
        void onReady().catch(error => {
          console.error('[BrandMigration] Application renderer failed to load', error);
          if (!disposed) setState({ phase: BrandMigrationPhase.Failed });
        });
      } else setState(next);
    };
    const unsubscribe = window.konikoniMigration.onChanged(next => { received = true; update(next); });
    void window.konikoniMigration.getState().then(next => {
      if (!received) update(next);
    }).catch(error => {
      console.error('[BrandMigration] Failed to read migration state', error);
      update({ phase: BrandMigrationPhase.Failed });
    });
    return () => { disposed = true; unsubscribe(); };
  }, [onReady]);
  const failed = state.phase === BrandMigrationPhase.Failed;
  const initializing = state.phase === BrandMigrationPhase.Initializing;
  return (
    <div className="app-shell relative flex h-screen flex-col overflow-hidden bg-surface-raised text-text-primary">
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
        {window.electron?.platform === 'win32' && <WindowsAppTitleBar startupLocked isOverlayActive onToggleSidebar={noop} onNewChat={noop} sidebarToggleLabel={t('collapse')} newChatLabel={t('newChat')} />}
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

      {/* Transparent overlay: the home page stays visible underneath, only a
          small status pill is drawn on top. It disappears when the real App
          mounts on `ready`. */}
      <div
        data-brand-migration-overlay="true"
        className="non-draggable absolute inset-0 z-[10050] flex items-center justify-center bg-black/[0.05] p-6"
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
            role="status"
            aria-live="polite"
            className="pointer-events-none flex max-w-[440px] items-center gap-3 rounded-full border border-black/5 bg-white/90 px-5 py-3 shadow-lg backdrop-blur-[2px] dark:border-white/10 dark:bg-black/70"
          >
            <span className="h-5 w-5 shrink-0 animate-spin rounded-full border-2 border-purple-200 border-t-purple-600" aria-hidden="true" />
            <div className="min-w-0 text-left">
              <p className="text-sm font-semibold">{t('brandMigrationTitle')}</p>
              <p className="mt-0.5 text-xs leading-5 opacity-70">
                {t(initializing ? 'brandMigrationInitializing' : 'brandMigrationProgress')}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}