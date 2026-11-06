import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { isExecutableSkill } from '../v131/partialSkills';

export function completeSkillRouting(extraction: ExtractionV13): ExtractionV13 {
  const result = structuredClone(extraction);
  for (const skill of result.skills.filter(isExecutableSkill)) {
    if (!result.agents.mission.tasks.some(task => task.skill_id === skill.id)) {
      result.agents.mission.tasks.push({ skill_id: skill.id, name: skill.name!.value, evidence: skill.name!.evidence });
    }
    if (!result.agents.routing.some(route => route.skill_id === skill.id)) {
      const scope = skill.scope.applies ?? skill.description;
      if (!scope) throw new Error(`Executable Skill has no grounded routing scope: ${skill.id}`);
      result.agents.routing.push({ skill_id: skill.id, when: structuredClone(scope), priority: null });
    }
  }
  return result;
}
