import type { ReactNode } from 'react';

import SidebarMenuIcon, { SidebarMenuIconName } from '../icons/SidebarMenuIcon';
import SidebarToggleIcon from '../icons/SidebarToggleIcon';

export function CoworkHomeHeader({ isSidebarCollapsed = false, isWindows = false, onToggleSidebar, onNewChat, updateBadge }: {
  isSidebarCollapsed?: boolean;
  isWindows?: boolean;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  updateBadge?: ReactNode;
}) {
  return (
    <div className="draggable relative z-10 flex h-16 items-center justify-between px-4 shrink-0">
      <div className="non-draggable h-8 flex items-center">
        {isSidebarCollapsed && !isWindows && (
          <div className="flex items-center gap-1 mr-2 pl-[68px]">
            <button
              type="button"
              onClick={onToggleSidebar}
              className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-secondary hover:bg-surface-raised transition-colors"
            >
              <SidebarToggleIcon className="h-4 w-4" isCollapsed={true} />
            </button>
            <button
              type="button"
              onClick={onNewChat}
              className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-secondary hover:bg-surface-raised transition-colors"
            >
              <SidebarMenuIcon name={SidebarMenuIconName.NewTask} className="h-4 w-4" />
            </button>
            {updateBadge}
          </div>
        )}
      </div>
      <div className="non-draggable flex items-center" />
    </div>
  );
}
