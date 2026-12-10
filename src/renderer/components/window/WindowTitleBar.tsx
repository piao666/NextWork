import React, { useEffect, useState } from 'react';

interface WindowTitleBarProps {
  startupLocked?: boolean;
  isOverlayActive?: boolean;
  inline?: boolean;
  className?: string;
}

type WindowState = {
  isMaximized: boolean;
  isFullscreen: boolean;
  isFocused: boolean;
};

const DEFAULT_STATE: WindowState = {
  isMaximized: false,
  isFullscreen: false,
  isFocused: true,
};

const WindowControlAction = {
  Minimize: 'minimize',
  Maximize: 'maximize',
  Restore: 'restore',
  Close: 'close',
} as const;
type WindowControlAction = typeof WindowControlAction[keyof typeof WindowControlAction];

const WINDOW_CAPTION_BUTTON_CLASS_NAME = 'non-draggable relative h-8 w-8 inline-flex items-center justify-center rounded-lg text-foreground/90 transition-colors hover:bg-surface-raised';
const WINDOW_CLOSE_CAPTION_BUTTON_CLASS_NAME = 'non-draggable inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-foreground/90 outline-none transition-colors duration-100 hover:bg-[#EE4646] hover:text-white focus-visible:bg-[#EE4646] focus-visible:text-white active:bg-[#d63e3e] active:text-white';

const reportWindowControlAction = (action: WindowControlAction): void => {
  const message = `window control requested action=${action}`;
  console.debug(`[WindowTitleBar] ${message}`);
  try {
    window.electron?.log?.fromRenderer?.('debug', 'WindowTitleBar', message);
  } catch {
    // Window controls must remain available even if diagnostic logging fails.
  }
};

const WindowTitleBar: React.FC<WindowTitleBarProps> = ({
  startupLocked = false,
  isOverlayActive = false,
  inline = false,
  className = '',
}) => {
  const electronApi = window.electron;
  const electronWindow = electronApi?.window;
  const platform = electronApi?.platform ?? 'unknown';
  const [state, setState] = useState<WindowState>(DEFAULT_STATE);

  useEffect(() => {
    if (startupLocked || platform !== 'win32' || !electronWindow) {
      return;
    }

    let disposed = false;
    electronWindow.isMaximized().then((isMaximized) => {
      if (!disposed) {
        setState((prev) => ({ ...prev, isMaximized }));
      }
    }).catch((error) => {
      console.error('Failed to get initial maximize state:', error);
    });

    const unsubscribe = electronWindow.onStateChanged((nextState) => {
      setState(nextState);
    });

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [electronWindow, platform, startupLocked]);

  const handleMinimize = () => {
    reportWindowControlAction(WindowControlAction.Minimize);
    electronWindow?.minimize();
  };

  const handleToggleMaximize = () => {
    reportWindowControlAction(
      state.isMaximized ? WindowControlAction.Restore : WindowControlAction.Maximize,
    );
    electronWindow?.toggleMaximize();
  };

  const handleClose = () => {
    reportWindowControlAction(WindowControlAction.Close);
    electronWindow?.close();
  };

  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    electronWindow?.showSystemMenu({
      x: event.clientX,
      y: event.clientY,
    });
  };

  const handleDoubleClick = () => {
    if (!state.isFullscreen) {
      handleToggleMaximize();
    }
  };

  if (platform !== 'win32') {
    return null;
  }

  const containerClassName = inline
    ? `window-controls-floating non-draggable flex h-8 items-center transition-opacity ${!state.isFocused ? 'opacity-70' : 'opacity-100'} ${className}`.trim()
    : `window-controls-floating non-draggable absolute top-0 right-0 z-[55] flex h-9 items-center transition-opacity ${
      !state.isFocused ? 'opacity-70' : 'opacity-100'
    } ${
      isOverlayActive
        ? 'bg-transparent'
        : 'bg-surface/35 backdrop-blur-sm'
    } ${className}`.trim();

  return (
    <div
      className={containerClassName}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
    >
      <button
        type="button"
        onClick={handleMinimize}
        className={WINDOW_CAPTION_BUTTON_CLASS_NAME}
        aria-label="Minimize"
        title="Minimize"
      >
        <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round">
          <path d="M2 6.5h8" />
        </svg>
      </button>
      <button
        type="button"
        onClick={handleToggleMaximize}
        className={WINDOW_CAPTION_BUTTON_CLASS_NAME}
        aria-label={state.isMaximized ? 'Restore' : 'Maximize'}
        title={state.isMaximized ? 'Restore' : 'Maximize'}
      >
        {state.isMaximized ? (
          <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1" strokeLinejoin="round">
            <path d="M4 1.5h6.5V8H8" />
            <rect x="1.5" y="4" width="6.5" height="6.5" rx="0.6" />
          </svg>
        ) : (
          <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1">
            <rect x="2" y="2" width="8" height="8" rx="0.7" />
          </svg>
        )}
      </button>
      <button
        type="button"
        onClick={handleClose}
        className={WINDOW_CLOSE_CAPTION_BUTTON_CLASS_NAME}
        aria-label="Close"
        title="Close"
      >
        <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round">
          <path d="M2 2l8 8" />
          <path d="M10 2L2 10" />
        </svg>
      </button>
    </div>
  );
};

export default WindowTitleBar;
