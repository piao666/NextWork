import { MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect } from 'react';

import { i18nService } from '../../services/i18n';
import { DEFAULT_SIDEBAR_WIDTH } from '../agentSidebar/constants';
import { CoworkTaskSearchRequestSource, CoworkUiEvent } from '../cowork/constants';
import SidebarMenuIcon, { SidebarMenuIconName } from '../icons/SidebarMenuIcon';
import SidebarToggleIcon from '../icons/SidebarToggleIcon';
import WindowTitleBar from './WindowTitleBar';

interface WindowsAppTitleBarProps {
  isOverlayActive?: boolean;
  isSidebarCollapsed?: boolean;
  sidebarWidth?: number;
  systemName?: string | null;
  appVersion?: string;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  sidebarToggleLabel?: string;
  newChatLabel?: string;
  updateBadge?: React.ReactNode;
}

const WindowsAppTitleBar: React.FC<WindowsAppTitleBarProps> = ({
  isOverlayActive = false,
  isSidebarCollapsed = false,
  sidebarWidth = DEFAULT_SIDEBAR_WIDTH,
  systemName,
  appVersion,
  onToggleSidebar,
  onNewChat,
  sidebarToggleLabel,
  newChatLabel,
  updateBadge,
}) => {
  useEffect(() => {
    if (window.electron.platform !== 'win32') return;

    const message = 'Windows app title bar mounted';
    console.debug(`[WindowsAppTitleBar] ${message}`);
    try {
      window.electron?.log?.fromRenderer?.('debug', 'WindowsAppTitleBar', message);
    } catch {
      // Best-effort diagnostic only.
    }
  }, []);

  const handleNewChatClick = useCallback(() => {
    const message = `new chat requested from top bar isSidebarCollapsed=${isSidebarCollapsed}`;
    console.debug(`[WindowsAppTitleBar] ${message}`);
    try {
      window.electron?.log?.fromRenderer?.('debug', 'WindowsAppTitleBar', message);
    } catch {
      // Best-effort diagnostic only.
    }
    onNewChat?.();
  }, [isSidebarCollapsed, onNewChat]);

  const handleSearchClick = useCallback(() => {
    window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutSearch, {
      detail: { source: CoworkTaskSearchRequestSource.WindowsTitleBar },
    }));
  }, []);

  if (window.electron.platform !== 'win32') {
    return null;
  }

  return (
    <div
      data-skin-app-titlebar="true"
      className="draggable relative flex h-12 shrink-0 items-center justify-end bg-surface-raised px-3 py-3"
    >
        <div
          data-skin-app-titlebar-sidebar="true"
          className={`absolute left-0 top-0 z-10 flex h-[92px] shrink-0 ${
          isSidebarCollapsed ? 'items-start gap-1 pl-5 pt-5' : 'flex-col bg-[var(--sidebar-background)] px-5 pt-5'
        }`}
        style={isSidebarCollapsed ? undefined : { width: sidebarWidth }}
      >
        <div className="flex h-4 w-full shrink-0 items-center justify-end">
          {import.meta.env.DEV && !isSidebarCollapsed && (
            <div data-sidebar-traffic-lights-preview="true" aria-hidden="true" className="mr-auto flex shrink-0 items-center gap-2">
              <span className="h-[12px] w-[12px] rounded-full bg-[#FF5F57]" />
              <span className="h-[12px] w-[12px] rounded-full bg-[#FEBC2E]" />
              <span className="h-[12px] w-[12px] rounded-full bg-[#28C840]" />
            </div>
          )}
          {(onToggleSidebar || onNewChat || updateBadge) && (
            <div className="non-draggable flex shrink-0 items-center gap-2">
              <div className="flex shrink-0 items-center gap-4">
                {updateBadge}
                {onToggleSidebar && (
                  <button
                    type="button"
                    onClick={onToggleSidebar}
                    className="inline-flex h-4 w-4 items-center justify-center text-secondary transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    aria-label={sidebarToggleLabel}
                    title={sidebarToggleLabel}
                  >
                    <SidebarToggleIcon className="h-4 w-4" isCollapsed={isSidebarCollapsed} />
                  </button>
                )}
                {!isSidebarCollapsed && (
                  <button
                    type="button"
                    onClick={handleSearchClick}
                    className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-secondary transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    aria-label={i18nService.t('search')}
                    title={i18nService.t('search')}
                  >
                    <MagnifyingGlassIcon className="h-4 w-4" />
                  </button>
                )}
                {onNewChat && (
                  <button
                    type="button"
                    onClick={handleNewChatClick}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    aria-label={newChatLabel}
                    title={newChatLabel}
                  >
                    <SidebarMenuIcon name={SidebarMenuIconName.NewTask} className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
        {!isSidebarCollapsed && (
          <div className="mt-[18px] flex h-[38px] min-w-0 flex-col gap-1 self-stretch">
            <span
              className="truncate text-[18px] font-bold leading-[22px] text-[#181818] dark:text-foreground"
              title={systemName ?? undefined}
            >
              {systemName || i18nService.t('cowork')}
            </span>
            {appVersion && (
              <span className="truncate text-xs font-normal leading-3 text-[#797979] dark:text-secondary">
                {appVersion}
              </span>
            )}
          </div>
        )}
      </div>
      <WindowTitleBar inline isOverlayActive={isOverlayActive} />
    </div>
  );
};

export default WindowsAppTitleBar;
