import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '../../services/i18n';
import { CoworkSessionStatusValue } from '../../types/cowork';
import Modal from '../common/Modal';
import {
  getIMSessionDisplayTitle,
  getIMSessionPlatformLabel,
  getIMSessionPlatformLogo,
} from '../cowork/imSessionDisplay';
import AliTaskErrorIcon from '../icons/AliTaskErrorIcon';
import EllipsisHorizontalIcon from '../icons/EllipsisHorizontalIcon';
import EmployeeIcon from '../icons/EmployeeIcon';
import { EmployeeIconName } from '../icons/employeeIconData';
import IMTaskPlatformIcon, { hasIMTaskPlatformIcon } from '../icons/IMTaskPlatformIcon';
import LoadingIcon from '../icons/LoadingIcon';
import PushPinIcon from '../icons/PushPinIcon';
import SidebarMenuIcon, { SidebarMenuIconName } from '../icons/SidebarMenuIcon';
import TrashIcon from '../icons/TrashIcon';
import { getActionMenuPosition } from './actionMenuPosition';
import { AgentSidebarIndicator } from './constants';
import {
  getScheduledTaskDisplayTitle,
  hasLegacyScheduledTaskTitle,
} from './scheduledTaskSession';
import { formatAgentTaskRelativeTime } from './time';
import type { AgentSidebarTaskNode } from './types';

interface AgentTaskRowProps {
  task: AgentSidebarTaskNode;
  isBatchMode: boolean;
  isSelected: boolean;
  contextLabel?: string;
  contextIcon?: React.ReactNode;
  isSelectionDisabled?: boolean;
  showBatchOption?: boolean;
  hasActiveSubagent?: boolean;
  isDocked?: boolean;
  onSelect: () => void;
  onDelete: () => Promise<void>;
  onShare: () => Promise<void>;
  onTogglePin: (pinned: boolean) => Promise<void>;
  onRename: (title: string) => Promise<void>;
  onToggleSelection: () => void;
  onEnterBatchMode: () => void;
}

const ACTION_MENU_HEIGHT = 164;
const ACTION_MENU_WITH_BATCH_HEIGHT = 198;

const AgentTaskRow: React.FC<AgentTaskRowProps> = ({
  task,
  isBatchMode,
  isSelected,
  contextLabel,
  contextIcon,
  isSelectionDisabled = false,
  showBatchOption = false,
  isDocked = false,
  onSelect,
  onDelete,
  onShare,
  onTogglePin,
  onRename,
  onToggleSelection,
  onEnterBatchMode,
}) => {
  const baseDisplayTitle = task.isScheduledTask
    ? getScheduledTaskDisplayTitle(task.title)
    : task.title;
  const imDisplayTitle = getIMSessionDisplayTitle(baseDisplayTitle, task.imPlatform).title;
  const displayTitle = task.isScheduledTask ? baseDisplayTitle : imDisplayTitle;
  const imPlatformLogo = task.isScheduledTask ? null : getIMSessionPlatformLogo(task.imPlatform);
  const imPlatformLabel = task.isScheduledTask ? null : getIMSessionPlatformLabel(task.imPlatform);
  // Keep a legacy prefix visible while editing so users can deliberately retain
  // or remove the heuristic marker. Persisted markers do not depend on the title.
  const editableTitle = task.isScheduledTask && hasLegacyScheduledTaskTitle(task.title)
    ? task.title
    : displayTitle;
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number } | null>(null);
  const [showConfirmDelete, setShowConfirmDelete] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [suppressPinHover, setSuppressPinHover] = useState(false);
  const [renameValue, setRenameValue] = useState(editableTitle);
  const menuRef = useRef<HTMLDivElement>(null);
  const actionButtonRef = useRef<HTMLButtonElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const isMenuOpen = menuPosition !== null;

  const calculateMenuPosition = useCallback(() => {
    const rect = actionButtonRef.current?.getBoundingClientRect();
    if (!rect) return null;

    const menuHeight = showBatchOption ? ACTION_MENU_WITH_BATCH_HEIGHT : ACTION_MENU_HEIGHT;
    return getActionMenuPosition(
      rect,
      actionButtonRef.current?.closest('[data-skin-sidebar]')?.getBoundingClientRect().right ?? rect.right,
      { width: window.innerWidth, height: window.innerHeight },
      menuHeight,
    );
  }, [showBatchOption]);

  const closeMenu = useCallback(() => {
    setMenuPosition(null);
  }, []);

  const toggleMenu = (event: React.MouseEvent) => {
    event.stopPropagation();
    if (isMenuOpen) {
      closeMenu();
      return;
    }

    const position = calculateMenuPosition();
    if (position) {
      setMenuPosition(position);
    }
  };

  useEffect(() => {
    if (!isRenaming) {
      setRenameValue(editableTitle);
    }
  }, [editableTitle, isRenaming]);

  useEffect(() => {
    if (!isMenuOpen) return;
    const focusTimer = window.requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    });
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !actionButtonRef.current?.contains(target)) {
        closeMenu();
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMenu();
        actionButtonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      window.cancelAnimationFrame(focusTimer);
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [closeMenu, isMenuOpen]);

  useEffect(() => {
    if (!isMenuOpen) return;
    const updateMenuPosition = () => {
      const position = calculateMenuPosition();
      if (position) {
        setMenuPosition(position);
      } else {
        closeMenu();
      }
    };
    window.addEventListener('resize', updateMenuPosition);
    return () => {
      window.removeEventListener('resize', updateMenuPosition);
    };
  }, [calculateMenuPosition, closeMenu, isMenuOpen]);

  useEffect(() => {
    if (!isRenaming) return;
    requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
  }, [isRenaming]);

  const handleRowClick = () => {
    if (isRenaming || isSelectionDisabled) return;
    if (isBatchMode) {
      onToggleSelection();
      return;
    }
    onSelect();
  };

  const handleRowKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handleRowClick();
    }
  };

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') {
      return;
    }
    const menuItems = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    );
    if (menuItems.length === 0) return;
    event.preventDefault();
    const currentIndex = menuItems.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? menuItems.length - 1
        : event.key === 'ArrowDown'
          ? (currentIndex + 1 + menuItems.length) % menuItems.length
          : (currentIndex - 1 + menuItems.length) % menuItems.length;
    menuItems[nextIndex]?.focus();
  };

  const handleRenameSave = async () => {
    const nextTitle = renameValue.trim();
    setIsRenaming(false);
    if (nextTitle && nextTitle !== editableTitle) {
      await onRename(nextTitle);
    }
  };

  const handleRenameCancel = () => {
    setRenameValue(editableTitle);
    setIsRenaming(false);
  };

  const indicatorLabel = task.indicator === AgentSidebarIndicator.PendingPermission
    ? i18nService.t('myAgentSidebarPendingPermission')
    : task.indicator === AgentSidebarIndicator.Running
      ? i18nService.t('myAgentSidebarRunning')
      : i18nService.t('myAgentSidebarUnreadResult');
  const menuItemClassName =
    'flex h-8 w-full items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-left text-[14px] font-normal leading-5 text-[#181818] transition-colors hover:bg-[rgba(225,227,232,0.5)] focus-visible:bg-[rgba(225,227,232,0.5)] dark:text-foreground dark:hover:bg-surface-raised dark:focus-visible:bg-surface-raised';
  const menuIconClassName = 'h-4 w-4 shrink-0';
  const relativeTime = formatAgentTaskRelativeTime(task.updatedAt || task.createdAt);
  const showRelativeTime = !task.pinned && !contextLabel && task.indicator !== AgentSidebarIndicator.PendingPermission;
  const pinLabel = task.pinned ? i18nService.t('coworkUnpinSession') : i18nService.t('coworkPinSession');
  const isActivityRow = !!contextLabel;
  const scheduledTaskLabel = i18nService.t('myAgentSidebarScheduledTask');
  const showRunningStatus =
    task.status === CoworkSessionStatusValue.Running
    || task.indicator === AgentSidebarIndicator.Running;
  const showCompletedStatus = task.indicator === AgentSidebarIndicator.CompletedUnread;
  const showErrorStatus = task.status === CoworkSessionStatusValue.Error;
  // 左侧插槽（absolute left-1）同时只容纳一个标记：状态标记与任务类型标记
  // （定时任务时钟 / IM 平台 logo）位置重合，靠 DOM 顺序决定叠放，后渲染的类型标记
  // 会盖住运行中、未读和失败告警。因此状态标记优先，类型标记让位。
  const showStatusMarker = showRunningStatus || showCompletedStatus || showErrorStatus;
  const showTypeMarker = !showStatusMarker && !isBatchMode;
  const statusLabel = showRunningStatus
    ? i18nService.t('myAgentSidebarRunning')
    : showCompletedStatus
      ? i18nService.t('coworkActivityCompleted')
      : i18nService.t('coworkActivityFailed');

  return (
    <div
      className={`agent-sidebar-row-box sidebar-task-row group group/task relative flex items-center gap-1.5 rounded-md ${
        isActivityRow ? 'min-h-[48px] py-1.5' : 'h-[30px]'
      } ${
        isBatchMode ? 'pl-2.5' : 'pl-[30px]'
      } ${!isDocked && !isActivityRow && !isBatchMode && !isRenaming && !isSelectionDisabled ? (isMenuOpen ? 'pr-[50px]' : `${task.pinned ? 'pr-7' : 'pr-2.5'} hover:pr-[50px] focus-within:pr-[50px]`) : 'pr-2.5'} text-sm font-[400] transition-colors ${
        isSelectionDisabled
          ? 'cursor-default text-foreground/30'
          : 'sidebar-interactive-row cursor-pointer text-[#181818] dark:text-foreground'
      }`}
      style={isDocked ? { backgroundColor: '#E1E3E8' } : undefined}
      data-agent-task-id={task.id}
      data-current-agent-task={task.isSelected && !isDocked ? 'true' : undefined}
      data-current-task-dock={isDocked ? 'true' : undefined}
      onClick={handleRowClick}
      onKeyDown={handleRowKeyDown}
      onMouseMove={() => setSuppressPinHover(false)}
      onMouseLeave={() => setSuppressPinHover(false)}
      role={isDocked ? 'button' : 'treeitem'}
      tabIndex={isSelectionDisabled ? -1 : 0}
      aria-level={isDocked ? undefined : isActivityRow ? 1 : 2}
      aria-selected={isDocked ? undefined : task.isSelected}
      aria-disabled={isSelectionDisabled || undefined}
    >
      {!isActivityRow
        && !isBatchMode
        && !isRenaming
        && showStatusMarker && (
        <span
          className="absolute left-2.5 top-1/2 inline-flex h-4 w-4 -translate-y-1/2 items-center justify-center"
          title={statusLabel}
          aria-label={statusLabel}
        >
          {showRunningStatus && (
            <img
              src={`${import.meta.env.BASE_URL}icon_loading.png`}
              alt=""
              className="h-4 w-4 animate-spin [animation-direction:reverse]"
              aria-hidden="true"
              draggable={false}
            />
          )}
          {showCompletedStatus && (
            <span className="h-[7px] w-[7px] rounded-full bg-[#179958]" aria-hidden="true" />
          )}
          {showErrorStatus && (
            <AliTaskErrorIcon
              className="h-4 w-4 text-[#F00E0E]"
              aria-hidden="true"
            />
          )}
        </span>
      )}

      {isBatchMode && !isDocked && (
        <input
          type="checkbox"
          checked={isSelected}
          onChange={(event) => {
            event.stopPropagation();
            onToggleSelection();
          }}
          onClick={(event) => event.stopPropagation()}
          className="h-3.5 w-3.5 shrink-0 rounded border-gray-300 accent-primary"
        />
      )}

      {isRenaming ? (
        <input
          ref={renameInputRef}
          value={renameValue}
          onChange={(event) => setRenameValue(event.target.value)}
          onClick={(event) => event.stopPropagation()}
          onBlur={() => void handleRenameSave()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              void handleRenameSave();
            }
            if (event.key === 'Escape') {
              handleRenameCancel();
            }
          }}
          className="min-w-0 flex-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-sm font-[400] text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
        />
      ) : (
        <>
          {task.isScheduledTask && showTypeMarker && (
            <span
              className={`absolute left-2.5 top-1/2 inline-flex h-4 w-4 -translate-y-1/2 items-center justify-center ${
                isSelectionDisabled ? 'text-foreground/30' : 'text-secondary'
              }`}
              role="img"
              title={scheduledTaskLabel}
              aria-label={scheduledTaskLabel}
            >
              <SidebarMenuIcon name={SidebarMenuIconName.ScheduledTask} className="h-3.5 w-3.5" />
            </span>
          )}
          {imPlatformLogo && imPlatformLabel && showTypeMarker && (
            <span
              className="absolute left-2.5 top-1/2 inline-flex h-4 w-4 -translate-y-1/2 items-center justify-center overflow-hidden rounded-full"
              role="img"
              title={imPlatformLabel}
              aria-label={imPlatformLabel}
            >
              {hasIMTaskPlatformIcon(task.imPlatform) ? (
                <IMTaskPlatformIcon platform={task.imPlatform} className="h-4 w-4" />
              ) : (
                <img
                  src={imPlatformLogo}
                  alt=""
                  className="h-4 w-4 rounded-full object-contain"
                  draggable={false}
                />
              )}
            </span>
          )}
          {isActivityRow && task.indicator === AgentSidebarIndicator.Running && (
            <span
              className="absolute left-2.5 top-1/2 inline-flex h-4 w-4 -translate-y-1/2 items-center justify-center"
              title={indicatorLabel}
              aria-label={indicatorLabel}
            >
              <LoadingIcon className="h-4 w-4 animate-spin text-secondary" aria-hidden="true" />
            </span>
          )}
          <span className={`min-w-0 flex-1 ${isActivityRow ? 'flex flex-col gap-0.5' : 'truncate'}`}>
            <span className={`sidebar-task-title truncate ${isDocked ? 'font-[600]' : task.isSelected && !isSelectionDisabled ? 'font-[500]' : 'font-[400]'}`}>{displayTitle}</span>
            {contextLabel && (
              <span className="flex min-w-0 items-center gap-1 text-[11px] font-[400] leading-4 text-secondary">
                {contextIcon && (
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                    {contextIcon}
                  </span>
                )}
                <span className="truncate">{contextLabel}</span>
              </span>
            )}
          </span>
          {task.indicator === AgentSidebarIndicator.PendingPermission && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] leading-3 text-primary group-hover/task:hidden group-focus-within/task:hidden"
              title={indicatorLabel}
              aria-label={indicatorLabel}
            >
              <span className="h-1 w-1 shrink-0 rounded-full bg-primary animate-pulse" aria-hidden="true" />
              {indicatorLabel}
            </span>
          )}
          {showRelativeTime && (
            <span
              className="shrink-0 whitespace-nowrap text-[12px] font-[400] text-foreground/45 group-hover/task:hidden group-focus-within/task:hidden"
              title={relativeTime.full}
            >
              {relativeTime.compact}
            </span>
          )}
        </>
      )}

      {!isDocked && !isActivityRow && !isBatchMode && !isRenaming && !isSelectionDisabled && (
        <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
          <button
            ref={actionButtonRef}
            type="button"
            onClick={toggleMenu}
            className={`inline-flex h-5 w-5 items-center justify-center rounded transition-[color,opacity] hover:text-[#181818] dark:hover:text-foreground focus-visible:text-[#181818] dark:focus-visible:text-foreground ${
              isMenuOpen ? 'text-[#181818] dark:text-foreground opacity-100' : 'text-[#8D8D8D] opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
            }`}
            aria-label={i18nService.t('coworkSessionActions')}
          >
            <EllipsisHorizontalIcon className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              const nextPinned = !task.pinned;
              setSuppressPinHover(true);
              event.currentTarget.blur();
              void onTogglePin(nextPinned);
            }}
            className={`group/pin inline-flex h-5 w-5 items-center justify-center rounded text-[#8D8D8D] transition-colors hover:text-[#181818] dark:hover:text-foreground focus-visible:text-[#181818] dark:focus-visible:text-foreground focus:outline-none ${
              task.pinned
                ? 'opacity-100'
                : suppressPinHover
                ? 'pointer-events-none opacity-0'
                : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100'
            }`}
            aria-label={pinLabel}
            title={pinLabel}
          >
            <PushPinIcon className={`h-4 w-4 ${task.pinned ? 'group-hover/task:hidden group-focus-visible/pin:hidden' : ''}`} />
            {task.pinned && (
              <PushPinIcon slashed className="hidden h-4 w-4 group-hover/task:block group-focus-visible/pin:block" />
            )}
          </button>
        </div>
      )}

      {!isDocked && isActivityRow && !isBatchMode && !isRenaming && !isSelectionDisabled && (
        <button
          ref={actionButtonRef}
          type="button"
          onClick={toggleMenu}
          className={`absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-foreground transition-opacity hover:opacity-[0.46] ${
            isMenuOpen ? 'opacity-[0.46]' : 'opacity-0 group-hover:opacity-[0.3] focus-visible:opacity-[0.46]'
          }`}
          aria-label={i18nService.t('coworkSessionActions')}
        >
          <EllipsisHorizontalIcon className="h-4 w-4" />
        </button>
      )}

      {menuPosition && createPortal(
        <div
          ref={menuRef}
          className="fixed z-[60] flex w-[140px] max-w-[calc(100vw-16px)] flex-col rounded-2xl bg-white p-2 shadow-[0_0_12px_rgba(0,0,0,0.08)] ring-1 ring-inset ring-black/[0.08] dark:bg-surface dark:ring-border"
          style={menuPosition}
          onClick={event => event.stopPropagation()}
          role="menu"
          onKeyDown={handleMenuKeyDown}
        >
          <div className="flex flex-col gap-0.5">
            {showBatchOption && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  closeMenu();
                  onEnterBatchMode();
                }}
                className={menuItemClassName}
                role="menuitem"
              >
                <EmployeeIcon name={EmployeeIconName.BatchTasks} className={menuIconClassName} />
                {i18nService.t('batchOperations')}
              </button>
            )}
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                closeMenu();
                setIsRenaming(true);
              }}
              className={menuItemClassName}
              role="menuitem"
            >
              <EmployeeIcon name={EmployeeIconName.RenameTask} className={menuIconClassName} />
              {i18nService.t('renameConversation')}
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                closeMenu();
                void onTogglePin(!task.pinned);
              }}
              className={menuItemClassName}
              role="menuitem"
            >
              <PushPinIcon slashed={task.pinned} className={menuIconClassName} />
              {task.pinned ? i18nService.t('coworkUnpinSession') : i18nService.t('coworkPinSession')}
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                closeMenu();
                void onShare();
              }}
              className={menuItemClassName}
              role="menuitem"
            >
              <EmployeeIcon name={EmployeeIconName.ShareTask} className={menuIconClassName} />
              {i18nService.t('coworkShareSession')}
            </button>
          </div>
          <div role="separator" className="my-2 h-0 shadow-[0_0_0_0.5px_rgba(225,227,232,0.5)] dark:shadow-[0_0_0_0.5px_var(--lobster-border)]" />
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              closeMenu();
              setShowConfirmDelete(true);
            }}
            className={`${menuItemClassName} !text-[#F00E0E]`}
            role="menuitem"
          >
            <TrashIcon className={menuIconClassName} />
            {i18nService.t('deleteSession')}
          </button>
        </div>,
        document.body,
      )}

      {showConfirmDelete && (
        <Modal
          onClose={() => setShowConfirmDelete(false)}
          className="w-full max-w-sm mx-4 bg-surface rounded-2xl shadow-xl overflow-hidden"
        >
          <div className="flex items-center gap-3 px-5 py-4">
            <div className="p-2 rounded-full bg-red-100 dark:bg-red-900/30">
              <ExclamationTriangleIcon className="h-4 w-4 text-red-600 dark:text-red-500" />
            </div>
            <h2 className="text-base text-foreground">
              {i18nService.t('deleteTaskConfirmTitle')}
            </h2>
          </div>
          <div className="px-5 pb-4">
            <p className="text-sm text-secondary">
              {i18nService.t('deleteTaskConfirmMessage')}
            </p>
          </div>
          <div className="flex items-center justify-end gap-3 px-5 py-4 border-t border-border">
            <button
              type="button"
              onClick={() => {
                setShowConfirmDelete(false);
              }}
              className="px-4 py-2 text-sm rounded-lg text-secondary hover:bg-surface-raised transition-colors"
            >
              {i18nService.t('cancel')}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowConfirmDelete(false);
                void onDelete();
              }}
              className="px-4 py-2 text-sm rounded-lg bg-red-500 text-white transition-colors hover:bg-red-600"
            >
              {i18nService.t('deleteSession')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
};

export default AgentTaskRow;
