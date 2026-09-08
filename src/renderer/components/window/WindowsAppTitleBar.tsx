import React, { useCallback, useEffect } from 'react';

import { useIsDark, WebpLogo } from '../EnterpriseLogo';
import ComposeIcon from '../icons/ComposeIcon';
import SidebarToggleIcon from '../icons/SidebarToggleIcon';
import WindowTitleBar from './WindowTitleBar';

interface WindowsAppTitleBarProps {
  isOverlayActive?: boolean;
  isSidebarCollapsed?: boolean;
  sidebarWidth?: number;
  logoUrl?: string | null;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  sidebarToggleLabel?: string;
  newChatLabel?: string;
  updateBadge?: React.ReactNode;
}

const WindowsAppTitleBar: React.FC<WindowsAppTitleBarProps> = ({
  isOverlayActive = false,
  isSidebarCollapsed = false,
  sidebarWidth = 244,
  logoUrl,
  onToggleSidebar,
  onNewChat,
  sidebarToggleLabel,
  newChatLabel,
  updateBadge,
}) => {
  const isDark = useIsDark();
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

  if (window.electron.platform !== 'win32') {
    return null;
  }

  return (
    <div
      data-skin-app-titlebar="true"
      className="draggable flex h-12 shrink-0 items-center justify-between bg-surface-raised pl-3 pr-3 py-3"
    >
      <div
        className={`flex h-full shrink-0 items-start ${isSidebarCollapsed ? 'gap-1' : ''}`}
        style={isSidebarCollapsed ? undefined : { width: Math.max(0, sidebarWidth - 24), justifyContent: 'flex-end' }}
      >
        <div className="flex shrink-0 items-center gap-2 w-full">
          {(onToggleSidebar || onNewChat || updateBadge) && (
            <div
              className={`non-draggable flex shrink-0 items-center gap-1 w-full ${
                (onToggleSidebar || onNewChat) && (updateBadge || !isSidebarCollapsed)
                  ? 'justify-between'
                  : 'justify-end'
              }`}
            >
              {!isSidebarCollapsed && (
                <div className="flex shrink-0 items-center gap-[9px] min-w-0">
                  {logoUrl ? (
                    <WebpLogo
                      iconUrl={logoUrl}
                      style={{ width: 'auto', height: 'auto', maxHeight: 36, maxWidth: 208, objectFit: 'contain' }}
                    />
                  ) : (
                    <img
                      src={`${import.meta.env.BASE_URL}secondaryhomeicon-${isDark ? 'black' : 'white'}.png`}
                      alt=""
                      style={{ width: 'auto', height: 'auto', maxHeight: 36, maxWidth: 208, objectFit: 'contain' }}
                      draggable={false}
                    />
                  )}
                </div>
              )}
              {updateBadge}
              {onToggleSidebar && (
                <button
                  type="button"
                  onClick={onToggleSidebar}
                  className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-secondary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  aria-label={sidebarToggleLabel}
                  title={sidebarToggleLabel}
                >
                  <SidebarToggleIcon className="h-4 w-4" isCollapsed={isSidebarCollapsed} />
                </button>
              )}
              {onNewChat && (
                <button
                  type="button"
                  onClick={handleNewChatClick}
                  className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  aria-label={newChatLabel}
                  title={newChatLabel}
                >
                  <ComposeIcon className="h-4 w-4" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      <WindowTitleBar inline isOverlayActive={isOverlayActive} />
    </div>
  );
};

export default WindowsAppTitleBar;