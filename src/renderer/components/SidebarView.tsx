import React, { useRef, useState } from 'react';

import { i18nService } from '../services/i18n';
import { DEFAULT_SIDEBAR_WIDTH } from './agentSidebar/constants';
import AliSearchIcon from './icons/AliSearchIcon';
import SidebarMenuIcon, { SidebarMenuIconName } from './icons/SidebarMenuIcon';
import SidebarScheduledTaskIcon from './icons/SidebarScheduledTaskIcon';
import SidebarToggleIcon from './icons/SidebarToggleIcon';

const SIDEBAR_COLLAPSE_TRANSITION_MS = 200;

const sidebarNavItemClassName =
  'agent-sidebar-row-box sidebar-interactive-row sidebar-navigation-item flex h-8 items-center gap-1.5 rounded-md px-2.5 text-left text-[14px] text-foreground transition-colors';
const activeSidebarNavItemClassName =
  `${sidebarNavItemClassName} sidebar-navigation-item-selected`;
const sidebarMenuIconClassName = 'sidebar-menu-icon h-4 w-4 shrink-0 text-[#3A3A3A] dark:text-foreground';
const sidebarBottomIconButtonClassName =
  'sidebar-utility-button inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-secondary transition-colors hover:text-foreground';

export interface SidebarViewProps {
  children?: React.ReactNode;
  platform?: string;
  sidebarWidth?: number;
  isCollapsed?: boolean;
  isResizing?: boolean;
  isNewTaskSelected?: boolean;
  systemName?: string | null;
  appVersion?: string;
  activeView?: string;
  onToggleCollapse?: () => void;
  onShowCowork?: () => void;
  onSearchChange?: (open: boolean) => void;
  onNewChat?: () => void;
  onShowScheduledTasks?: () => void;
  onShowSkills?: () => void;
  onShowMcp?: () => void;
  onShowKits?: () => void;
  onShowAgents?: () => void;
  onShowWorkshop?: () => void;
  onShowLibrary?: () => void;
}
const noop = () => {};

/** Shared sidebar chrome; session/account controllers are supplied as children. */
export function SidebarView({
  children, platform, sidebarWidth = DEFAULT_SIDEBAR_WIDTH, isCollapsed = false,
  isResizing = false, isNewTaskSelected = true, systemName, appVersion, activeView = 'cowork',
  onToggleCollapse, onShowCowork = noop, onSearchChange: setIsSearchOpen = noop,
  onNewChat = noop, onShowScheduledTasks = noop, onShowSkills = noop, onShowMcp = noop,
  onShowKits = noop, onShowAgents = noop, onShowWorkshop = noop, onShowLibrary = noop,
}: SidebarViewProps) {
  const isMac = platform === 'darwin';
  const showHeaderRow = platform !== 'win32';
  const [skillsMenuPosition, setSkillsMenuPosition] = useState<{ left: number; top: number } | null>(null);
  const skillsMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const showSkillsMenu = () => {
    const rect = skillsMenuTriggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setSkillsMenuPosition({
      left: Math.min(window.innerWidth - 168, Math.max(8, rect.right - 29)),
      top: Math.min(window.innerHeight - 138, Math.max(8, rect.top)),
    });
  };
  return (
    <aside
      data-skin-sidebar="true"
      className={`relative shrink-0 overflow-hidden bg-[var(--sidebar-background)] font-normal ${
        isResizing ? '' : 'sidebar-transition'
      }`}
      style={{ width: isCollapsed ? 0 : sidebarWidth, '--sidebar-skin-width': `${sidebarWidth}px` } as React.CSSProperties}
    >
      <div
        className={`flex h-full flex-col transition-opacity ease-out ${
          isCollapsed ? 'pointer-events-none opacity-0' : 'opacity-100'
        }`}
        style={{
          width: sidebarWidth,
          transitionDuration: `${SIDEBAR_COLLAPSE_TRANSITION_MS}ms`,
        }}
      >
      <div className={showHeaderRow ? 'shrink-0 pb-4' : 'shrink-0 pb-4 pt-[54px]'}>
        {showHeaderRow && (
          <div data-skin-sidebar-header="true" className="draggable sidebar-header-drag h-[102px] px-5">
            <div className={`flex h-16 items-center justify-end gap-4 ${isMac ? 'pl-[68px]' : ''}`}>
              <button
                type="button"
                onClick={onToggleCollapse}
                className="sidebar-utility-button non-draggable -m-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-secondary transition-colors hover:text-foreground"
                aria-label={isCollapsed ? i18nService.t('expand') : i18nService.t('collapse')}
              >
                <SidebarToggleIcon className="h-4 w-4" isCollapsed={isCollapsed} />
              </button>
              <button
                type="button"
                onClick={() => {
                  onShowCowork();
                  setIsSearchOpen(true);
                }}
                className="sidebar-utility-button non-draggable -m-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-secondary transition-colors hover:text-foreground"
                aria-label={i18nService.t('search')}
                title={i18nService.t('search')}
              >
                <AliSearchIcon className="h-4 w-4" />
              </button>
            </div>
            <div className="flex h-[38px] min-w-0 flex-col gap-1">
              <div
                className="truncate text-[18px] font-bold leading-[22px] text-[#181818] dark:text-foreground"
                title={systemName ?? undefined}
              >
                {systemName || i18nService.t('cowork')}
              </div>
              {appVersion && (
                <div className="truncate text-xs font-normal leading-3 text-[#797979] dark:text-secondary">
                  {appVersion}
                </div>
              )}
            </div>
          </div>
        )}
        <div className={`space-y-0.5 px-[10px] ${showHeaderRow ? 'mt-4' : ''}`}>
          <button
            type="button"
            data-onboarding-target="new-task"
            onClick={() => {
              onNewChat();
            }}
            className={isNewTaskSelected ? activeSidebarNavItemClassName : sidebarNavItemClassName}
            aria-current={isNewTaskSelected ? 'page' : undefined}
          >
            <SidebarMenuIcon name={SidebarMenuIconName.NewTask} className={sidebarMenuIconClassName} />
            {i18nService.t('newChat')}
          </button>
          <button
            type="button"
            onClick={() => {
              setIsSearchOpen(false);
              onShowScheduledTasks();
            }}
            className={activeView === 'scheduledTasks' ? activeSidebarNavItemClassName : sidebarNavItemClassName}
            aria-current={activeView === 'scheduledTasks' ? 'page' : undefined}
          >
            <SidebarScheduledTaskIcon className={sidebarMenuIconClassName} />
            {i18nService.t('scheduledTasks')}
          </button>
          <div
            className="relative mt-1"
            onMouseEnter={showSkillsMenu}
            onMouseLeave={() => setSkillsMenuPosition(null)}
            onFocus={showSkillsMenu}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                setSkillsMenuPosition(null);
              }
            }}
          >
            <button
              ref={skillsMenuTriggerRef}
              type="button"
              onClick={() => {
                setIsSearchOpen(false);
                onShowSkills();
              }}
              className={activeView === 'skills' || activeView === 'mcp' || activeView === 'kits' ? activeSidebarNavItemClassName : sidebarNavItemClassName}
              aria-current={activeView === 'skills' || activeView === 'mcp' || activeView === 'kits' ? 'page' : undefined}
              aria-haspopup="menu"
              aria-expanded={skillsMenuPosition !== null}
              aria-label={i18nService.t('skillsAndConnectors')}
              title={i18nService.t('skillsAndConnectors')}
            >
              <span
                aria-hidden="true"
                className={`${sidebarMenuIconClassName} bg-current`}
                style={{
                  WebkitMask: `url("${import.meta.env.BASE_URL}new/NW_icon_skill.svg") center / contain no-repeat`,
                  mask: `url("${import.meta.env.BASE_URL}new/NW_icon_skill.svg") center / contain no-repeat`,
                }}
              />
              <span className="min-w-0 truncate">{i18nService.t('skillsAndConnectors')}</span>
            </button>
            {skillsMenuPosition && (
              <div
                role="menu"
                className="fixed z-[60] h-[130px] w-40 rounded-lg border border-[#E1E3E8] bg-white p-2 shadow-lg dark:border-border dark:bg-surface"
                style={{ left: skillsMenuPosition.left, top: skillsMenuPosition.top }}
              >
                {[
                  { key: 'skills', label: i18nService.t('skills'), icon: 'icon-NW_icon_jineng1', action: onShowSkills },
                  { key: 'mcp', label: i18nService.t('connectors'), icon: 'icon-NW_icon_lianjieqi', action: onShowMcp },
                  { key: 'kits', label: i18nService.t('kits'), icon: 'icon-NW_icon_zhuanjiataojian', action: onShowKits },
                ].map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsSearchOpen(false);
                      setSkillsMenuPosition(null);
                      item.action();
                    }}
                    aria-current={activeView === item.key ? 'page' : undefined}
                    className="sidebar-interactive-row sidebar-navigation-item flex h-[38px] w-36 items-center gap-[4px] rounded-lg px-2 text-left text-[14px] font-[400] leading-5 text-[#181818] transition-colors dark:text-foreground"
                  >
                    <i className={`iconfont ${item.icon} inline-flex h-4 w-4 shrink-0 items-center justify-center`} style={{ fontSize: 16, lineHeight: 1 }} aria-hidden="true" />
                    <span className="font-[400]">{item.label}</span>
                    {activeView === item.key && (
                      <svg
                        aria-hidden="true"
                        width="9"
                        height="7"
                        viewBox="0 0 9 7"
                        fill="none"
                        className="ml-auto h-[7px] w-[9px] shrink-0 text-[#294AFB]"
                      >
                        <path
                          d="M0.75 3.5 3.25 6.25 8.25 0.75"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setIsSearchOpen(false);
              onShowAgents();
            }}
            className={activeView === 'agents' ? activeSidebarNavItemClassName : sidebarNavItemClassName}
            aria-current={activeView === 'agents' ? 'page' : undefined}
            data-distillation-anchor="true"
            title={i18nService.t('myAgents')}
          >
            <SidebarMenuIcon name={SidebarMenuIconName.DigitalEmployee} className={sidebarMenuIconClassName} />
            <span className="min-w-0 truncate">{i18nService.t('myAgents')}</span>
          </button>
          {/* 【Demo】进化工坊（1030 需求 3.3 自进化），设计定稿后转正。
              位置按设计稿放在「数字分身」和「我的文件」之间。 */}
          <button
            type="button"
            onClick={() => {
              setIsSearchOpen(false);
              onShowWorkshop();
            }}
            className={activeView === 'workshop' ? activeSidebarNavItemClassName : sidebarNavItemClassName}
            aria-current={activeView === 'workshop' ? 'page' : undefined}
            title={i18nService.t('workshopTitle')}
          >
            {/* 图标 2026-10-30 按用户点名换成项目图标字体 `icon-NW_icon_jinhua`
                （public/iconfont，index.html 已引入），写法与上面技能菜单一致。 */}
            <i
              aria-hidden="true"
              className={`iconfont icon-NW_icon_jinhua inline-flex items-center justify-center ${sidebarMenuIconClassName}`}
              style={{ fontSize: 16, lineHeight: 1 }}
            />
            <span className="min-w-0 truncate">{i18nService.t('workshopTitle')}</span>
          </button>
          {/* [网站功能已注释] 隐藏侧边栏「网站」入口
          <button
            type="button"
            onClick={() => {
              setIsSearchOpen(false);
              onShowSites();
            }}
            className={activeView === 'sites' ? activeSidebarNavItemClassName : sidebarNavItemClassName}
            aria-current={activeView === 'sites' ? 'page' : undefined}
          >
            <SidebarSitesIcon className="h-4 w-4 shrink-0" />
            {i18nService.t('sitesTitle')}
          </button>
          */}
          <button
            type="button"
            onClick={() => {
              setIsSearchOpen(false);
              onShowLibrary();
            }}
            className={activeView === 'library' ? activeSidebarNavItemClassName : sidebarNavItemClassName}
            aria-current={activeView === 'library' ? 'page' : undefined}
          >
            <span
              aria-hidden="true"
              className={`${sidebarMenuIconClassName} bg-current`}
              style={{
                WebkitMask: `url("${import.meta.env.BASE_URL}new/NW_icon_file.svg") center / contain no-repeat`,
                mask: `url("${import.meta.env.BASE_URL}new/NW_icon_file.svg") center / contain no-repeat`,
              }}
            />
            <span className="min-w-0 truncate">{i18nService.t('librarySidebarTitle')}</span>
          </button>
          </div>
      </div>
      {children ?? <><div className="relative min-h-0 flex-1" /><div className="shrink-0 pb-3 pt-2"><div className="flex items-center justify-end pb-0 pl-5 pr-3 pt-1"><SidebarSettingsButton /></div></div></>}
      </div>
    </aside>
  );
}

export function SidebarSettingsButton({ onClick }: { onClick?: () => void }) {
  return (
              <button
                type="button"
                onClick={onClick}
                className={sidebarBottomIconButtonClassName}
                aria-label={i18nService.t('settings')}
              >
                <i
                  className="iconfont icon-Nw_icon_jinengguanli inline-flex h-5 w-5 shrink-0 items-center justify-center"
                  style={{ fontSize: 20, lineHeight: 1 }}
                  aria-hidden="true"
                />
              </button>
  );
}
