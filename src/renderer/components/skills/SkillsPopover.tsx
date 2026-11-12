import { CheckIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSelector } from 'react-redux';

import { i18nService } from '../../services/i18n';
import {
  isHiddenCSkill,
  resolveInstalledSkillDescriptionSync,
  skillService,
} from '../../services/skill';
import { RootState } from '../../store';
import { Skill } from '../../types/skill';
import SearchIcon from '../icons/SearchIcon';

interface SkillsPopoverProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectSkill: (skill: Skill) => void;
  onManageSkills: () => void;
  anchorRef: React.RefObject<HTMLElement>;
  asSubmenu?: boolean;
  autoFocusSearch?: boolean;
  /** Keep the input picker grouped with official skills first. */
  officialFirst?: boolean;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}

interface SkillTooltip {
  description: string;
  nameEn: string;
  nameZh: string;
  top: number;
  left: number;
}

interface PopoverPosition {
  top: number;
  left: number;
  maxHeight: number;
}

const customSkillIconColors = [
  { backgroundColor: 'rgba(41, 74, 251, 0.1)', color: '#294AFB' },
  { backgroundColor: 'rgba(13, 149, 97, 0.1)', color: '#0D9561' },
  { backgroundColor: 'rgba(243, 127, 19, 0.1)', color: '#F37F13' },
  { backgroundColor: 'rgba(243, 127, 19, 0.1)', color: '#F37F13' },
] as const;

const SkillsPopover: React.FC<SkillsPopoverProps> = ({
  isOpen,
  onClose,
  onSelectSkill,
  onManageSkills,
  anchorRef,
  asSubmenu = false,
  autoFocusSearch = true,
  officialFirst = false,
  onMouseEnter,
  onMouseLeave,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [i18nReady, setI18nReady] = useState(() => skillService.hasLocalizedSkillDescriptions());
  const [, setSkillNameTranslationTick] = useState(0);
  const [skillTooltip, setSkillTooltip] = useState<SkillTooltip | null>(null);
  const [popoverPosition, setPopoverPosition] = useState<PopoverPosition | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const skills = useSelector((state: RootState) => state.skill.skills);
  const activeSkillIds = useSelector((state: RootState) => state.skill.activeSkillIds);
  const shouldUseFallbackDescription = i18nReady || i18nService.getLanguage() !== 'zh';

  const filteredSkills = skills
    .filter(skill => skill.enabled && !isHiddenCSkill(skill.skillKey, skill.name))
    .filter((skill) => {
      const query = searchQuery.toLowerCase();
      const searchable = skillService.getInstalledSkillSearchableText(skill);
      const description = shouldUseFallbackDescription
        ? resolveInstalledSkillDescriptionSync(skillService.getLocalizedSkillDescription(
          skill.id,
          skill.name,
          skill.description,
          skill.descriptionZh,
        ))
        : '';
      return searchable.includes(query) || description.toLowerCase().includes(query);
    });
  const orderedSkills = officialFirst
    ? [...filteredSkills].sort((a, b) => Number(b.isOfficial) - Number(a.isOfficial))
    : filteredSkills;

  useEffect(() => {
    if (!isOpen) return;
    skillService.fetchMarketplaceSkills()
      .then(() => setI18nReady(true))
      .catch(() => setI18nReady(true));
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    return skillService.onNameTranslationsUpdated(() => {
      setSkillNameTranslationTick(tick => tick + 1);
    });
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && autoFocusSearch && searchInputRef.current) {
      setTimeout(() => searchInputRef.current?.focus(), 0);
    }
    if (!isOpen) {
      setSearchQuery('');
      setSkillTooltip(null);
    }
  }, [isOpen, autoFocusSearch]);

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

  useEffect(() => {
    if (!isOpen) return;

    const updatePopoverPosition = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;

      const rect = anchor.getBoundingClientRect();
      const viewportPadding = 8;
      const popoverWidth = 320;
      const preferredHeight = 474;
      const maxHeight = Math.max(1, window.innerHeight - viewportPadding * 2);
      const height = Math.min(preferredHeight, maxHeight);
      const preferredTop = asSubmenu ? rect.top - 30 : rect.top - height - 8;
      const top = Math.min(
        Math.max(viewportPadding, preferredTop),
        Math.max(viewportPadding, window.innerHeight - height - viewportPadding),
      );
      const preferredLeft = asSubmenu ? rect.right + 8 : rect.left;
      const left = Math.min(
        Math.max(viewportPadding, preferredLeft),
        Math.max(viewportPadding, window.innerWidth - popoverWidth - viewportPadding),
      );

      setPopoverPosition({ top, left, maxHeight });
    };

    updatePopoverPosition();
    window.addEventListener('resize', updatePopoverPosition);
    window.addEventListener('scroll', updatePopoverPosition, true);
    return () => {
      window.removeEventListener('resize', updatePopoverPosition);
      window.removeEventListener('scroll', updatePopoverPosition, true);
    };
  }, [anchorRef, asSubmenu, isOpen]);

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
  };

  const handleManageSkills = () => {
    onManageSkills();
    onClose();
  };

  const showSkillTooltip = (
    event: React.MouseEvent<HTMLDivElement>,
    nameEn: string,
    nameZh: string,
    description: string,
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const tooltipHeight = 158;
    const tooltipWidth = 300;
    const viewportPadding = 8;
    const fitsRight = rect.right + 8 + tooltipWidth <= window.innerWidth - viewportPadding;
    const preferredLeft = fitsRight ? rect.right + 8 : rect.left - tooltipWidth - 8;
    setSkillTooltip({
      nameEn,
      nameZh,
      description,
      left: Math.min(
        Math.max(viewportPadding, preferredLeft),
        Math.max(viewportPadding, window.innerWidth - tooltipWidth - viewportPadding),
      ),
      top: Math.min(
        Math.max(viewportPadding, rect.top),
        Math.max(viewportPadding, window.innerHeight - tooltipHeight - viewportPadding),
      ),
    });
  };

  if (!isOpen) return null;

  const popoverPositionClassName = asSubmenu ? 'fixed z-[10001]' : 'fixed z-50';

  return (
    <>
      <div
        ref={popoverRef}
        data-skill-popover
        className={`${popoverPositionClassName} flex h-[474px] w-[320px] flex-col rounded-xl border-[0.5px] border-[#EAEAEA] bg-white px-2 py-3 shadow-[0_4px_12px_0_rgba(0,0,0,0.08)] dark:border-border dark:bg-surface`}
        style={popoverPosition ? {
          top: popoverPosition.top,
          left: popoverPosition.left,
          maxHeight: popoverPosition.maxHeight,
          height: Math.min(474, popoverPosition.maxHeight),
        } : { visibility: 'hidden' }}
        role="menu"
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
      >
        <div className="relative h-8 w-[304px] shrink-0">
          <SearchIcon className="absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-[#868686] dark:text-secondary" />
          <input
            ref={searchInputRef}
            type="text"
            placeholder={i18nService.t('searchSkills')}
            value={searchQuery}
            onChange={event => setSearchQuery(event.target.value)}
            className="h-8 w-full rounded-lg border-0 bg-[rgba(225,227,232,0.5)] py-0 pl-8 pr-3 text-sm text-[#181818] placeholder:text-[#868686] focus:outline-none focus:ring-0 dark:bg-white/[0.08] dark:text-foreground dark:placeholder:text-secondary"
          />
        </div>

        <div className="mt-1.5 min-h-0 flex-1 space-y-0.5 overflow-x-hidden overflow-y-auto">
          {orderedSkills.length === 0 ? (
            <div className="px-4 py-6 text-center text-sm text-[#868686] dark:text-secondary">
              {i18nService.t('noSkillsAvailable')}
            </div>
          ) : (
            orderedSkills.map((skill, index) => {
              const isActive = activeSkillIds.includes(skill.skillKey);
              const nameParts = skillService.resolveInstalledSkillNameParts(skill);
              const description = shouldUseFallbackDescription
                ? resolveInstalledSkillDescriptionSync(skillService.getLocalizedSkillDescription(
                  skill.id,
                  skill.name,
                  skill.description,
                  skill.descriptionZh,
                ))
                : '';
              const customSkillIndex = orderedSkills
                .slice(0, index)
                .filter(candidate => !candidate.isOfficial)
                .length;
              const iconColors = customSkillIconColors[customSkillIndex % customSkillIconColors.length];
              const secondaryText = [nameParts.zh, description].filter(Boolean).join(' / ');

              return (
                <div
                  key={skill.skillKey}
                  className="h-[50px] w-full"
                  onMouseEnter={event => showSkillTooltip(
                    event,
                    nameParts.en,
                    nameParts.zh ?? '',
                    description,
                  )}
                  onMouseLeave={() => setSkillTooltip(null)}
                >
                  <button
                    onClick={() => handleSelectSkill(skill)}
                    className={`flex h-[50px] w-full items-start gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[rgba(225,227,232,0.5)] dark:hover:bg-white/[0.08] ${
                      isActive ? 'bg-[rgba(41,74,251,0.1)] dark:bg-primary/15' : ''
                    }`}
                  >
                    <span
                      className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded text-[10px] font-medium leading-4"
                      style={skill.isOfficial
                        ? { backgroundColor: '#000000', color: '#FFFFFF' }
                        : iconColors}
                    >
                      {skill.isOfficial
                        ? '官'
                        : (nameParts.en.trim().charAt(0) || skill.name.trim().charAt(0)).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium leading-5 text-[#181818] dark:text-foreground">
                        {nameParts.en}
                      </span>
                      <span className="mt-0.5 block truncate text-xs leading-4 text-[#868686] dark:text-secondary">
                        {secondaryText}
                      </span>
                    </span>
                    {isActive && (
                      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded bg-[#294AFB]">
                        <CheckIcon className="h-3 w-3 text-white" strokeWidth={3} />
                      </span>
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="mt-4 shrink-0 border-t border-[#EAEAEA] pt-1 dark:border-border">
          <button
            onClick={handleManageSkills}
            className="flex h-8 w-[304px] items-center gap-2 rounded-lg px-2 py-1.5 text-sm leading-5 text-[#181818] transition-colors hover:bg-[rgba(225,227,232,0.5)] dark:text-foreground dark:hover:bg-white/[0.08]"
          >
            <i
              className="iconfont icon-Nw_icon_jinengguanli flex h-4 w-4 shrink-0 items-center justify-center text-[#181818] dark:text-foreground"
              style={{ fontSize: 16, lineHeight: 1 }}
              aria-hidden="true"
            />
            <span>{i18nService.t('manageSkills')}</span>
          </button>
        </div>
      </div>

      {skillTooltip && createPortal(
        <div
          role="tooltip"
          className="pointer-events-none fixed z-[10001] w-[300px] overflow-y-auto rounded-2xl border-[0.5px] border-[#EAEAEA] bg-white p-3 shadow-[0_4px_12px_0_rgba(0,0,0,0.08)] dark:border-border dark:bg-surface"
          style={{
            left: skillTooltip.left,
            top: skillTooltip.top,
            maxHeight: window.innerHeight - skillTooltip.top - 8,
          }}
        >
          <div className="truncate text-sm font-medium leading-5 text-[#181818] dark:text-foreground">
            {skillTooltip.nameEn}
          </div>
          <div className="mt-0.5 break-words text-xs leading-4 text-[#868686] dark:text-secondary">
            {[skillTooltip.nameZh, skillTooltip.description].filter(Boolean).join(' / ')}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
};

export default SkillsPopover;
