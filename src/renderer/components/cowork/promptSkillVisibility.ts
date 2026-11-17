export const resolveVisiblePromptSkillIds = ({
  activeSkillIds,
  agentSkillIds,
  explicitlySelectedSkillIds,
}: {
  activeSkillIds: string[];
  agentSkillIds: string[];
  explicitlySelectedSkillIds: string[];
}): string[] => {
  const agentSkillIdSet = new Set(agentSkillIds);
  const explicitlySelectedSkillIdSet = new Set(explicitlySelectedSkillIds);

  return activeSkillIds.filter(skillId => (
    explicitlySelectedSkillIdSet.has(skillId) || !agentSkillIdSet.has(skillId)
  ));
};
