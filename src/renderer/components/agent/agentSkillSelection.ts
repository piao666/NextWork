interface SelectableSkill { id: string; skillKey: string }

export function isAgentSkillSelected(skill: SelectableSkill, selectedSkillIds: readonly string[]): boolean {
  return selectedSkillIds.includes(skill.skillKey) || selectedSkillIds.includes(skill.id);
}

export function selectedAgentSkillsFirst<Skill extends SelectableSkill>(skills: readonly Skill[], selectedSkillIds: readonly string[]): Skill[] {
  const selected = new Set(selectedSkillIds);
  const rank = (skill: Skill) => Number(selected.has(skill.skillKey) || selected.has(skill.id));
  return [...skills].sort((first, second) => rank(second) - rank(first));
}

export function toggleAgentSkill(skill: SelectableSkill, selectedSkillIds: readonly string[]): string[] {
  return isAgentSkillSelected(skill, selectedSkillIds)
    ? selectedSkillIds.filter(id => id !== skill.skillKey && id !== skill.id)
    : [...selectedSkillIds, skill.skillKey];
}
