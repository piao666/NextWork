import { CheckIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { i18nService } from '../../services/i18n';
import {
  isHiddenCSkill,
  resolveInstalledSkillDescriptionSync,
  skillService,
} from '../../services/skill';
import { RootState } from '../../store';
import { Skill } from '../../types/skill';
import Cog6ToothIcon from '../icons/Cog6ToothIcon';
import SearchIcon from '../icons/SearchIcon';

interface SkillsPopoverProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectSkill: (skill: Skill) => void;
  onManageSkills: () => void;
  anchorRef: React.RefObject<HTMLElement>;
  asSubmenu?: boolean;
  autoFocusSearch?: boolean;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}

const SkillsPopover: React.FC<SkillsPopoverProps> = ({
  isOpen,
  onClose,
  onSelectSkill,
  onManageSkills,
  anchorRef,
  asSubmenu = false,
  autoFocusSearch = true,
  onMouseEnter,
  onMouseLeave,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [maxListHeight, setMaxListHeight] = useState(256); // default max-h-64 = 256px
  const [i18nReady, setI18nReady] = useState(() => skillService.hasLocalizedSkillDescriptions());
  const [, setSkillNameTranslationTick] = useState(0);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** 打开时全量列表的实际高度：搜索过滤（含空态）时用作列表区最小高度，弹层高度不变化 */
  const lastListHeightRef = useRef<number | null>(null);
  const skills = useSelector((state: RootState) => state.skill.skills);
  const activeSkillIds = useSelector((state: RootState) => state.skill.activeSkillIds);
  const shouldUseFallbackDescription = i18nReady || i18nService.getLanguage() !== 'zh';

  // Filter enabled skills based on search query
  const filteredSkills = skills
    .filter(s => s.enabled && !isHiddenCSkill(s.id, s.name))
    .filter(s => {
      const query = searchQuery.toLowerCase();
      const searchable = skillService.getInstalledSkillSearchableText(s);
      const description = shouldUseFallbackDescription
        ? resolveInstalledSkillDescriptionSync(skillService.getLocalizedSkillDescription(s.id, s.name, s.description, s.descriptionZh))
        : '';
      return searchable.includes(query) || description.toLowerCase().includes(query);
    });

  // Load localized skill descriptions from marketplace/localSkill metadata.
  // 必须无条件触发：fetchMarketplaceSkills 内部有缓存，幂等；
  // 不能依赖 hasLocalizedSkillDescriptions()，否则本地 kit 描述命中会跳过市场拉取，
  // marketplaceCache 保持为空 → 已安装市场技能查不到 displayName.zh 的中文名。
  useEffect(() => {
    if (!isOpen) return;
    skillService.fetchMarketplaceSkills()
      .then(() => setI18nReady(true))
      .catch(() => setI18nReady(true));
  }, [isOpen]);

  // 双语列表：市场描述缓存落地后强制重渲染，让中文副标题出现
  useEffect(() => {
    if (!isOpen) return;
    const unsubscribe = skillService.onNameTranslationsUpdated(() => {
      setSkillNameTranslationTick(tick => tick + 1);
    });
    return unsubscribe;
  }, [isOpen]);

  // Calculate available height and focus search input when popover opens
  useEffect(() => {
    const updateMaxListHeight = () => {
      if (!anchorRef.current) return;
      const anchorRect = anchorRef.current.getBoundingClientRect();
      const maxHeight = asSubmenu ? 300 : 256;
      const minHeight = asSubmenu ? 180 : 120;
      const availableHeight = asSubmenu
        ? anchorRect.bottom - 72
        // Available height = distance from top of viewport to anchor, minus padding for search bar (~120px) and some margin (~60px)
        : anchorRect.top - 120 - 60;
      // 矮窗口（≤680px，与 .cowork-home-content 的 max-height 媒体查询同一阈值）：
      // 非子菜单列表默认只露两个技能项，按实测项高×2 收敛，第三项不再把输入区顶出屏幕。
      const smallWindow = !asSubmenu && window.innerHeight <= 680;
      let cap = maxHeight;
      if (smallWindow) {
        const firstItem = listRef.current?.querySelector('button');
        const itemHeight = firstItem?.getBoundingClientRect().height;
        cap = itemHeight ? itemHeight * 2 + 8 : 172; // + 列表 py-1（上下各 4px）
      }
      setMaxListHeight(Math.max(minHeight, Math.min(cap, availableHeight)));
    };

    if (isOpen) {
      updateMaxListHeight();
      // 弹层打开期间拖动窗口高度，可用空间变了要跟着重算，否则矮窗口下列表仍在原地卡住
      window.addEventListener('resize', updateMaxListHeight);
      if (autoFocusSearch && searchInputRef.current) {
        setTimeout(() => searchInputRef.current?.focus(), 0);
      }
    }
    if (!isOpen) {
      setSearchQuery('');
      lastListHeightRef.current = null;
    }
    return () => window.removeEventListener('resize', updateMaxListHeight);
  }, [isOpen, anchorRef, asSubmenu, autoFocusSearch]);

  // 记录全量列表高度作为弹层的固定列表高：只在未搜索时测量，一旦开始输入搜索词
  // 就不再更新，列表区始终用打开时的完整高度，过滤出少数结果/空态时弹层高度不变。
  // maxListHeight 要进依赖：open 时 setMaxListHeight 是异步提交的，若不在高度
  // 落地后重测一次，子菜单形态会记录到旧上限(256)而实际列表有 300 → 结果区仍矮一截。
  useEffect(() => {
    if (isOpen && searchQuery === '' && filteredSkills.length > 0 && listRef.current) {
      lastListHeightRef.current = listRef.current.offsetHeight;
    }
  }, [isOpen, searchQuery, filteredSkills.length, maxListHeight]);

  // Handle click outside
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      const isInsidePopover = popoverRef.current?.contains(target);
      const isInsideAnchor = anchorRef.current?.contains(target);

      if (!isInsidePopover && !isInsideAnchor) {
        onClose();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen, onClose, anchorRef]);

  // Handle escape key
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

  const handleSelectSkill = (skill: Skill) => {
    onSelectSkill(skill);
    // Don't close popover to allow multi-selection
  };

  const handleManageSkills = () => {
    onManageSkills();
    onClose();
  };

  if (!isOpen) return null;

  const popoverClassName = asSubmenu
    ? 'absolute bottom-0 left-[calc(100%-1px)] z-[60] w-72 overflow-hidden rounded-xl border border-border bg-surface shadow-xl'
    : 'absolute bottom-full left-0 z-50 mb-2 w-72 rounded-xl border border-border bg-surface shadow-xl';
  const searchWrapperClassName = 'p-3 border-b border-border';
  const searchInputClassName = 'w-full pl-9 pr-3 py-2 text-sm rounded-lg bg-surface dark:bg-[#1B1D27] text-foreground placeholder-secondary border border-border focus:outline-none focus:ring-2 focus:ring-primary';
  const listClassName = 'overflow-y-auto py-1';
  const listStyle: React.CSSProperties = {
    maxHeight: `${maxListHeight}px`,
    // 搜索过滤时空态靠打开时记录的完整高度撑住，弹层总高不塌缩；
    // 但窗口矮时不得超过当前可用高度，否则 min-height 会盖过 max-height
    // 把列表撑到 256px，弹层压住下面的输入框（max 与 min 同时存在时按大者渲染）。
    minHeight: `${Math.min(lastListHeightRef.current ?? maxListHeight, maxListHeight)}px`,
  };
  const emptyStateClassName = 'px-4 py-6 text-center text-sm text-secondary';

  return (
    <div
      ref={popoverRef}
      data-skill-popover
      className={popoverClassName}
      role="menu"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {/* Search input */}
      <div className={searchWrapperClassName}>
        <div className="relative">
          <SearchIcon className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-secondary" />
          <input
            ref={searchInputRef}
            type="text"
            placeholder={i18nService.t('searchSkills')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className={searchInputClassName}
          />
        </div>
      </div>

      {/* Skills list */}
      <div ref={listRef} className={listClassName} style={listStyle}>
        {filteredSkills.length === 0 ? (
          <div className={emptyStateClassName}>
            {i18nService.t('noSkillsAvailable')}
          </div>
        ) : (
          filteredSkills.map((skill) => {
            const isActive = activeSkillIds.includes(skill.id);
            const nameParts = skillService.resolveInstalledSkillNameParts(skill);
            const description = shouldUseFallbackDescription
              ? resolveInstalledSkillDescriptionSync(skillService.getLocalizedSkillDescription(skill.id, skill.name, skill.description, skill.descriptionZh))
              : '';
            return (
              <button
                key={skill.id}
                onClick={() => handleSelectSkill(skill)}
                className={`w-full flex flex-col px-3 py-2.5 text-left transition-colors ${
                  isActive ? 'dark:bg-primary/10 bg-primary/10' : 'hover:bg-primary/10 dark:hover:bg-[#242830]'
                }`}
              >
                <div className="flex w-full items-start gap-3">
                  <div
                    className="mt-0.5 w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0"
                    style={{ background: 'rgba(0, 135, 255, 0.1)' }}
                  >
                    <i className="iconfont icon-ico_jineng" style={{ fontSize: 20, color: '#0087FF' }} />
                  </div>
                  <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium truncate text-[#2B2B2B] dark:text-white">
                        {nameParts.en}
                      </span>
                      {skill.isOfficial && (
                        <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-primary/10 text-primary flex-shrink-0">
                          {i18nService.t('official')}
                        </span>
                      )}
                    </div>
                    {nameParts.zh && (
                      <span className="truncate text-[#A5A5A5] dark:text-[#878B9F] dark:opacity-[0.65]" style={{ fontSize: 12, fontWeight: 'normal', lineHeight: '16px', display: 'flex', alignItems: 'center', letterSpacing: 0, fontVariationSettings: '"opsz" auto' }}>
                        {nameParts.zh}
                      </span>
                    )}
                  </div>
                  {isActive && (
                    <div
                      className="mt-1 flex h-4 w-4 flex-shrink-0 items-center justify-center rounded"
                      style={{ backgroundColor: '#294AFB' }}
                    >
                      <CheckIcon className="h-3 w-3 text-white" strokeWidth={3} />
                    </div>
                  )}
                </div>
                {description && (
                  <p className="text-xs text-secondary truncate mt-1">
                    {description}
                  </p>
                )}
              </button>
            );
          })
        )}
      </div>

      {!asSubmenu && (
        <div className="border-t border-border">
          <button
            onClick={handleManageSkills}
            className="w-full flex items-center justify-between px-4 py-3 text-sm text-foreground hover:bg-surface-raised transition-colors rounded-b-xl"
          >
            <span>{i18nService.t('manageSkills')}</span>
            <Cog6ToothIcon className="h-4 w-4" style={{ color: '#6C7280' }} />
          </button>
        </div>
      )}
    </div>
  );
};

export default SkillsPopover;
