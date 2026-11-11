import React, { useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';

import { i18nService } from '../../services/i18n';
import {
  isHiddenCSkill,
  resolveInstalledSkillDescriptionSync,
  skillService,
} from '../../services/skill';
import { RootState } from '../../store';
import EmployeeIcon from '../icons/EmployeeIcon';
import { EmployeeIconName } from '../icons/employeeIconData';
import { isAgentSkillSelected, selectedAgentSkillsFirst, toggleAgentSkill } from './agentSkillSelection';
import EmployeeTaskErrorIcon from './EmployeeTaskErrorIcon';

interface AgentSkillSelectorProps {
  selectedSkillIds: string[];
  onChange: (skillIds: string[]) => void;
}

const AgentSkillSelector: React.FC<AgentSkillSelectorProps> = ({ selectedSkillIds, onChange }) => {
  const skills = useSelector((state: RootState) => state.skill.skills);
  const [search, setSearch] = useState('');
  const [, setSkillNameTranslationTick] = useState(0);
  const [i18nReady, setI18nReady] = useState(() => skillService.hasLocalizedSkillDescriptions());
  const shouldUseFallbackDescription = i18nReady || i18nService.getLanguage() !== 'zh';


  // Load localized skill descriptions from marketplace API
  // 必须无条件触发：fetchMarketplaceSkills 内部有缓存，幂等；
  // 不能依赖 hasLocalizedSkillDescriptions()，否则已安装技能不在本地 kit 描述里、
  // 又因为某个 kit 已有描述命中而跳过 market 拉取 → 描述会回退成英文。
  useEffect(() => {
    skillService.fetchMarketplaceSkills()
      .then(() => setI18nReady(true))
      .catch(() => setI18nReady(true));
  }, []);

  // 市场描述缓存落地后强制重渲染，让中文副标题出现（公共订阅）
  useEffect(() => {
    const unsubscribe = skillService.onNameTranslationsUpdated(() => {
      setSkillNameTranslationTick(tick => tick + 1);
    });
    return unsubscribe;
  }, []);

  const enabledSkills = useMemo(
    () => skills.filter((s) => s.enabled && !isHiddenCSkill(s.skillKey, s.name)),
    [skills],
  );

  const filteredSkills = useMemo(() => {
    const q = search.trim().toLowerCase();
    return selectedAgentSkillsFirst(enabledSkills.filter((skill) => {
      if (!q) return true;
      // 与首页技能弹窗同一套双语可搜索文本（en + zh + id），中英文都能命中
      const searchable = skillService.getInstalledSkillSearchableText(skill);
      const localizedDescription = shouldUseFallbackDescription
        ? resolveInstalledSkillDescriptionSync(skillService.getLocalizedSkillDescription(skill.id, skill.name, skill.description, skill.descriptionZh))
        : '';
      return searchable.includes(q) || localizedDescription.toLowerCase().includes(q);
    }), selectedSkillIds);
  }, [enabledSkills, search, shouldUseFallbackDescription, selectedSkillIds]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div data-employee-skill-hint="true" className="mb-4 flex shrink-0 items-start gap-1.5 text-xs leading-5 text-secondary">
        <EmployeeTaskErrorIcon className="employee-task-error-icon mt-[3px] h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{i18nService.t('agentSkillsHint')}</span>
      </div>

      <div data-employee-skill-search="true" className="mb-4 shrink-0">
        <div className="relative min-w-0 flex-1 mr-[10px]">
          <div className="absolute left-3 top-1/2 -translate-y-1/2">
          <EmployeeIcon name={EmployeeIconName.Search} className="h-4 w-4 text-[#868686]" />
        </div>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={i18nService.t('agentSkillsSearch')}
            className="h-9 w-full rounded-full pl-9 pr-3 text-xs text-foreground placeholder:text-muted focus:outline-none bg-surface dark:bg-[rgba(141,141,141,0.1)] border border-[rgba(141,141,141,0.1)]"
          />
        </div>
      </div>

      <div data-employee-skill-list="true" className="min-h-0 flex-1 overflow-y-auto pr-1" style={{ paddingBottom: '20px' }}>
        {filteredSkills.length === 0 ? (
          <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-border text-sm text-secondary/60">
            {enabledSkills.length === 0
              ? i18nService.t('agentSkillsNoInstalled')
              : i18nService.t('agentSkillsNoMatches')}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3">
            {filteredSkills.map((skill) => {
              const isSelected = isAgentSkillSelected(skill, selectedSkillIds);
              const nameParts = skillService.resolveInstalledSkillNameParts(skill);
              const description = shouldUseFallbackDescription
                ? resolveInstalledSkillDescriptionSync(skillService.getLocalizedSkillDescription(skill.id, skill.name, skill.description, skill.descriptionZh))
                : '';

              return (
                <div
                  key={skill.skillKey}
                  data-employee-skill-card="true"
                  className="group relative flex min-h-[96px] items-start gap-3 rounded-lg border border-border bg-surface px-3.5 py-3 text-left transition-colors hover:border-primary"
                >
                  {/* 技能图标盒子（当前暂时注释掉，不展示图标） */}
                  {/*
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-raised">
                    <SkillIcon className="h-[18px] w-[18px] text-secondary" />
                  </div>
                  */}
                  <div className="min-w-0 flex-1 pr-8">
                    <div className="flex items-center gap-2.5">
                      {/* 前面直接展示名字本身（不翻译），后面的中文才走翻译 */}
                      <div className="truncate text-sm font-medium leading-6 text-foreground">
                        {nameParts.en}
                      </div>
                      {nameParts.zh && (
                        <>
                          <div className="h-[10px] w-px flex-shrink-0" style={{ backgroundColor: 'var(--lobster-border)' }} />
                          <span className="truncate text-muted" style={{ fontSize: 12 }}>{nameParts.zh}</span>
                        </>
                      )}
                    </div>
                    {description && (
                      <div className="mt-1 line-clamp-2 text-xs leading-[20px] text-secondary">
                        {description}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label={nameParts.zh || nameParts.en}
                    data-employee-skill-toggle="true"
                    aria-pressed={isSelected}
                    onClick={() => onChange(toggleAgentSkill(skill, selectedSkillIds))}
                    className={`absolute right-3.5 top-3.5 flex h-4 w-7 cursor-pointer items-center rounded-full transition-colors focus:outline-none ${
                      isSelected ? 'bg-primary' : 'bg-surface-raised'
                    }`}
                  >
                    <div
                      className={`h-3 w-3 rounded-full bg-surface shadow transition-all ${
                        isSelected ? 'translate-x-3.5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default AgentSkillSelector;
