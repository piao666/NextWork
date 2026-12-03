import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import { getCompactFolderName, isDirectoryMissing, isInsideInstallDirectory } from '../../utils/path';
import ChevronRightIcon from '../icons/ChevronRightIcon';
import ClockIcon from '../icons/ClockIcon';
import FolderIcon from '../icons/FolderIcon';
import FolderPlusIcon from '../icons/FolderPlusIcon';

interface PathTooltipProps {
  path: string;
  anchorRect: DOMRect | null;
  visible: boolean;
}

const PathTooltip: React.FC<PathTooltipProps> = ({ path, anchorRect, visible }) => {
  if (!visible || !anchorRect) return null;

  const style: React.CSSProperties = {
    position: 'fixed',
    top: anchorRect.top - 8,
    left: anchorRect.left + anchorRect.width / 2,
    transform: 'translate(-50%, -100%)',
    maxWidth: '400px',
    zIndex: 10002,
  };

  return (
    <div
      style={style}
      className="pointer-events-none break-all rounded-xl border border-border bg-background px-3.5 py-2.5 text-[13px] leading-relaxed text-foreground shadow-xl"
    >
      {path}
    </div>
  );
};

interface FolderSelectorPopoverProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectFolder: (path: string) => void;
  anchorRef: React.RefObject<HTMLElement>;
  portal?: boolean;
  placement?: 'top' | 'bottom';
  customRecentFolders?: string[];
}

const POPOVER_WIDTH = 224;
const POPOVER_VIEWPORT_MARGIN = 8;
const RECENT_FOLDERS_STORAGE_KEY = 'cowork.recentFolders';
const RECENT_FOLDERS_LIMIT = 10;

const readStoredRecentFolders = (): string[] => {
  try {
    const raw = window.localStorage.getItem(RECENT_FOLDERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((folder): folder is string => typeof folder === 'string' && folder.trim().length > 0);
  } catch {
    return [];
  }
};

const rememberRecentFolder = (folder: string): void => {
  const trimmed = folder.trim();
  if (!trimmed) return;
  try {
    const next = [trimmed, ...readStoredRecentFolders().filter(item => item !== trimmed)]
      .slice(0, RECENT_FOLDERS_LIMIT);
    window.localStorage.setItem(RECENT_FOLDERS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // localStorage may be unavailable in private or restricted renderer contexts.
  }
};

const writeStoredRecentFolders = (folders: string[]): void => {
  try {
    window.localStorage.setItem(RECENT_FOLDERS_STORAGE_KEY, JSON.stringify(folders.slice(0, RECENT_FOLDERS_LIMIT)));
  } catch {
    // 同上：存不了不影响使用，下次打开再探一遍就是。
  }
};

/**
 * 只保留磁盘上还在的目录（2026-11-28 测试反馈：已删除的文件夹，「最近使用」里也要删掉）。
 * 判死口径见 utils/path.ts 的 isDirectoryMissing；并发探测，单个探测失败按「还在」。
 */
export const filterExistingDirectories = async (folders: string[]): Promise<string[]> => {
  const statFile = window.electron?.dialog?.statFile;
  if (!statFile) return folders;
  const results = await Promise.all(folders.map(async (folder) => {
    try {
      const stat = await statFile(folder);
      return { folder, exists: !isDirectoryMissing(stat) };
    } catch {
      return { folder, exists: true };
    }
  }));
  return results.filter(item => item.exists).map(item => item.folder);
};

const FolderSelectorPopover: React.FC<FolderSelectorPopoverProps> = ({
  isOpen,
  onClose,
  onSelectFolder,
  anchorRef,
  portal = false,
  placement = 'top',
  customRecentFolders,
}) => {
  const [recentFolders, setRecentFolders] = useState<string[]>([]);
  const [showRecentSubmenu, setShowRecentSubmenu] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [submenuPosition, setSubmenuPosition] = useState({ top: 0, left: 0 });
  const [tooltipState, setTooltipState] = useState<{
    visible: boolean;
    path: string;
    rect: DOMRect | null;
  }>({ visible: false, path: '', rect: null });
  const [portalStyle, setPortalStyle] = useState<React.CSSProperties>({});
  const popoverRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const recentFoldersRef = useRef<HTMLDivElement>(null);
  const tooltipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submenuCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const updatePortalPosition = useCallback(() => {
    if (!anchorRef.current) return;
    const rect = anchorRef.current.getBoundingClientRect();
    const left = Math.min(
      Math.max(rect.left, POPOVER_VIEWPORT_MARGIN),
      window.innerWidth - POPOVER_WIDTH - POPOVER_VIEWPORT_MARGIN,
    );
    const nextStyle: React.CSSProperties = {
      left,
      position: 'fixed',
      width: POPOVER_WIDTH,
      zIndex: 10000,
    };

    if (placement === 'top') {
      nextStyle.bottom = window.innerHeight - rect.top + 8;
    } else {
      nextStyle.top = rect.bottom + 8;
    }

    setPortalStyle(nextStyle);
  }, [anchorRef, placement]);

  useEffect(() => {
    return () => {
      if (tooltipTimerRef.current) {
        clearTimeout(tooltipTimerRef.current);
      }
      if (submenuCloseTimerRef.current) {
        clearTimeout(submenuCloseTimerRef.current);
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (isOpen && portal) {
      updatePortalPosition();
    }
  }, [isOpen, portal, updatePortalPosition]);

  useEffect(() => {
    if (isOpen) {
      const loadRecentFolders = async () => {
        setIsLoading(true);
        try {
          let merged: string[];
          if (customRecentFolders && customRecentFolders.length > 0) {
            // Merge the caller-provided folders (current agent's own working dir,
            // i.e. the most-recently chosen one) on top of the persisted recent cwds,
            // dedup so the freshly chosen folder is always selectable / overridable.
            const serverFolders = await coworkService.getRecentCwds(10);
            const seen = new Set<string>();
            merged = [];
            for (const folder of [
              ...customRecentFolders,
              ...readStoredRecentFolders(),
              ...serverFolders,
            ]) {
              const trimmed = folder.trim();
              if (!trimmed || seen.has(trimmed)) continue;
              seen.add(trimmed);
              merged.push(trimmed);
            }
          } else {
            const serverFolders = await coworkService.getRecentCwds(10);
            const seen = new Set<string>();
            merged = [];
            for (const folder of [...readStoredRecentFolders(), ...serverFolders]) {
              const trimmed = folder.trim();
              if (!trimmed || seen.has(trimmed)) continue;
              seen.add(trimmed);
              merged.push(trimmed);
            }
          }
          // 已删除的目录不进「最近使用」（2026-11-28 测试反馈）。当前正在用的目录
          // （customRecentFolders）也一并判——它被删了同样不该出现在列表里。
          const existing = await filterExistingDirectories(merged);
          // 本地记住的那份顺手清掉死路径，免得每次打开都重新探一遍。
          const stored = readStoredRecentFolders();
          const keptStored = stored.filter(item => existing.includes(item));
          if (keptStored.length !== stored.length) {
            writeStoredRecentFolders(keptStored);
          }
          setRecentFolders(existing);
        } catch (error) {
          console.error('Failed to load recent folders:', error);
          setRecentFolders([
            ...(customRecentFolders ?? []),
            ...readStoredRecentFolders(),
          ].filter((folder, index, folders) => folders.indexOf(folder) === index));
        } finally {
          setIsLoading(false);
        }
      };
      void loadRecentFolders();
    } else {
      setShowRecentSubmenu(false);
      setTooltipState({ visible: false, path: '', rect: null });
      if (tooltipTimerRef.current) {
        clearTimeout(tooltipTimerRef.current);
        tooltipTimerRef.current = null;
      }
      if (submenuCloseTimerRef.current) {
        clearTimeout(submenuCloseTimerRef.current);
        submenuCloseTimerRef.current = null;
      }
    }
  }, [isOpen, customRecentFolders]);

  useEffect(() => {
    if (!isOpen || !portal) return;

    window.addEventListener('resize', updatePortalPosition);
    window.addEventListener('scroll', updatePortalPosition, true);

    return () => {
      window.removeEventListener('resize', updatePortalPosition);
      window.removeEventListener('scroll', updatePortalPosition, true);
    };
  }, [isOpen, portal, updatePortalPosition]);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      const isInsidePopover = popoverRef.current?.contains(target);
      const isInsideSubmenu = submenuRef.current?.contains(target);
      const isInsideAnchor = anchorRef.current?.contains(target);

      if (!isInsidePopover && !isInsideSubmenu && !isInsideAnchor) {
        onClose();
      }
    };

    document.addEventListener('mousedown', handleClickOutside, true);
    return () => document.removeEventListener('mousedown', handleClickOutside, true);
  }, [anchorRef, isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (showRecentSubmenu && recentFoldersRef.current) {
      const rect = recentFoldersRef.current.getBoundingClientRect();
      setSubmenuPosition({
        top: rect.top,
        left: rect.right + 4,
      });
    }
  }, [showRecentSubmenu]);

  const isWindowsDriveRoot = (dirPath: string): boolean => {
    if (window.electron?.platform !== 'win32') return false;
    return /^[a-zA-Z]:[/\\]?$/.test(dirPath.trim());
  };

  const showFolderRejectedToast = (messageKey: string) => {
    window.dispatchEvent(
      new CustomEvent('app:showToast', {
        detail: i18nService.t(messageKey),
      }),
    );
  };

  /**
   * 选目录护栏(2026-11-13 杜英含事故):磁盘根目录 与 程序安装目录内部
   * 都不允许作为工作目录。返回 true 表示已拦下(调用方直接 return)。
   * 主进程各写入入口另有同口径闸门,这里只是让用户当场看到原因。
   */
  const rejectInvalidFolder = async (dirPath: string): Promise<boolean> => {
    if (isWindowsDriveRoot(dirPath)) {
      showFolderRejectedToast('folderDriveRootNotAllowed');
      return true;
    }
    try {
      const installDirectory = await window.electron.appInfo.getInstallDirectory();
      if (installDirectory && isInsideInstallDirectory(dirPath, installDirectory)) {
        showFolderRejectedToast('folderInsideInstallDirNotAllowed');
        return true;
      }
    } catch (error) {
      // 取不到安装目录时不阻断选择,保存链路的主进程闸门仍会兜底。
      console.error('Failed to resolve install directory:', error);
    }
    return false;
  };

  const handleAddFolder = async () => {
    onClose();
    try {
      const result = await window.electron.dialog.selectDirectory();
      if (result.success && result.path) {
        if (await rejectInvalidFolder(result.path)) return;
        rememberRecentFolder(result.path);
        onSelectFolder(result.path);
      }
    } catch (error) {
      console.error('Failed to select directory:', error);
    }
  };

  const handleSelectRecentFolder = async (path: string) => {
    if (await rejectInvalidFolder(path)) return;
    rememberRecentFolder(path);
    onSelectFolder(path);
    onClose();
  };

  const handleFolderMouseEnter = useCallback(
    (path: string, event: React.MouseEvent<HTMLButtonElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      if (tooltipTimerRef.current) {
        clearTimeout(tooltipTimerRef.current);
      }
      tooltipTimerRef.current = setTimeout(() => {
        setTooltipState({
          visible: true,
          path: getCompactFolderName(path, 120) || i18nService.t('noFolderSelected'),
          rect,
        });
      }, 300);
    },
    [],
  );

  const handleFolderMouseLeave = useCallback(() => {
    if (tooltipTimerRef.current) {
      clearTimeout(tooltipTimerRef.current);
      tooltipTimerRef.current = null;
    }
    setTooltipState({ visible: false, path: '', rect: null });
  }, []);

  const truncatePath = (path: string, maxLength = 40): string => {
    if (!path) return i18nService.t('noFolderSelected');
    return getCompactFolderName(path, maxLength) || i18nService.t('noFolderSelected');
  };

  const handleSubmenuMouseEnter = useCallback(() => {
    if (submenuCloseTimerRef.current) {
      clearTimeout(submenuCloseTimerRef.current);
      submenuCloseTimerRef.current = null;
    }
    setShowRecentSubmenu(true);
  }, []);

  const handleSubmenuMouseLeave = useCallback(() => {
    if (submenuCloseTimerRef.current) {
      clearTimeout(submenuCloseTimerRef.current);
    }
    submenuCloseTimerRef.current = setTimeout(() => {
      setShowRecentSubmenu(false);
      submenuCloseTimerRef.current = null;
    }, 150);
  }, []);

  if (!isOpen) return null;

  const popoverContent = (
    <>
      <div
        ref={popoverRef}
        style={portal ? portalStyle : undefined}
        className={`${portal ? '' : 'absolute bottom-full left-0 mb-2'} w-56 rounded-lg border border-border bg-surface shadow-lg z-50`}
      >
        <button
          onClick={handleAddFolder}
          className="w-full rounded-t-lg px-3 py-2.5 text-sm text-foreground transition-colors hover:bg-surface-raised"
        >
          <div className="flex items-center gap-3">
            <FolderPlusIcon className="h-4 w-4 text-secondary" />
            <span>{i18nService.t('addFolder')}</span>
          </div>
        </button>

        <div
          ref={recentFoldersRef}
          className="relative"
          onMouseEnter={handleSubmenuMouseEnter}
          onMouseLeave={handleSubmenuMouseLeave}
        >
          <button className="w-full rounded-b-lg px-3 py-2.5 text-sm text-foreground transition-colors hover:bg-surface-raised">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <ClockIcon className="h-4 w-4 text-secondary" />
                <span>{i18nService.t('recentFolders')}</span>
              </div>
              <ChevronRightIcon className="h-3 w-3 text-secondary" />
            </div>
          </button>
        </div>
      </div>

      {showRecentSubmenu && (
        <div
          ref={submenuRef}
          className="fixed z-[10001] max-h-80 w-64 overflow-y-auto rounded-lg border border-border bg-surface shadow-lg"
          style={{ top: submenuPosition.top, left: submenuPosition.left }}
          onMouseEnter={handleSubmenuMouseEnter}
          onMouseLeave={handleSubmenuMouseLeave}
        >
          {isLoading ? (
            <div className="px-3 py-2.5 text-sm text-secondary">{i18nService.t('loading')}</div>
          ) : recentFolders.length === 0 ? (
            <div className="px-3 py-2.5 text-sm text-secondary">
              {i18nService.t('noRecentFolders')}
            </div>
          ) : (
            recentFolders.map((folder, index) => (
              <button
                key={index}
                onClick={() => void handleSelectRecentFolder(folder)}
                onMouseEnter={event => handleFolderMouseEnter(folder, event)}
                onMouseLeave={handleFolderMouseLeave}
                className="w-full px-3 py-2 text-left text-sm text-foreground transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-surface-raised"
              >
                <div className="flex items-center gap-2">
                  <FolderIcon className="h-4 w-4 flex-shrink-0 text-secondary" />
                  <span className="truncate">{truncatePath(folder)}</span>
                </div>
              </button>
            ))
          )}
        </div>
      )}

      <PathTooltip
        path={tooltipState.path}
        anchorRect={tooltipState.rect}
        visible={tooltipState.visible}
      />
    </>
  );

  return portal ? createPortal(popoverContent, document.body) : popoverContent;
};

export default FolderSelectorPopover;
