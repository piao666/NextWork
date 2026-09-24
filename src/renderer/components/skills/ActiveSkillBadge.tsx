import React from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { i18nService } from '../../services/i18n';
import { resolveInstalledSkillNameSync } from '../../services/skill';
import { RootState } from '../../store';
import { toggleActiveSkill } from '../../store/slices/skillSlice';
import SkillSelectionIcon from '../icons/SkillSelectionIcon';
import XMarkIcon from '../icons/XMarkIcon';

const ActiveSkillBadge = React.forwardRef<HTMLDivElement>((_, ref) => {
  const dispatch = useDispatch();
  const activeSkillIds = useSelector((state: RootState) => state.skill.activeSkillIds);
  const skills = useSelector((state: RootState) => state.skill.skills);

  const activeSkills = activeSkillIds
    .map(id => skills.find(s => s.skillKey === id))
    .filter((s): s is NonNullable<typeof s> => s !== undefined);

  if (activeSkills.length === 0) return null;

  const handleRemoveSkill = (e: React.MouseEvent, skillId: string) => {
    e.stopPropagation();
    dispatch(toggleActiveSkill(skillId));
  };

  return (
    <div ref={ref} className="flex flex-nowrap items-center gap-1.5">
      {activeSkills.map(skill => {
        const displayName = resolveInstalledSkillNameSync(skill);
        return (
          <button
            type="button"
            key={skill.skillKey}
            onClick={(e) => handleRemoveSkill(e, skill.skillKey)}
            className="group inline-flex h-5 max-w-[240px] items-center gap-1 rounded bg-[rgba(225,227,232,0.5)] py-0.5 pl-1.5 pr-2 text-xs font-normal leading-4 text-black transition-colors hover:bg-[#E1E3E8] dark:bg-white/[0.08] dark:text-foreground dark:hover:bg-white/[0.12]"
            title={i18nService.t('clearSkill')}
          >
            <span className="relative flex h-3 w-3 shrink-0 items-center justify-center">
              <SkillSelectionIcon className="h-3 w-3 text-black transition-opacity group-hover:opacity-0 dark:text-foreground" />
              <XMarkIcon className="absolute h-3 w-3 text-black opacity-0 transition-opacity group-hover:opacity-100 dark:text-foreground" />
            </span>
            <span className="min-w-0 truncate">
              {displayName}
            </span>
          </button>
        );
      })}
    </div>
  );
});

ActiveSkillBadge.displayName = 'ActiveSkillBadge';

export default ActiveSkillBadge;
