import type { InitialProfile } from '../../shared/agentDistillation/contracts';
import type { CreateAgentRequest } from '../types/agent';
import { i18nService } from './i18n';

const profileText = (value: string): string => value.trim().replace(/[\\`*_{}\[\]<>#]/g, '\\$&');

export function agentFormCreationRequest(input: {
  name: string; goal: string; taskPlan: string; model: string; icon: string; skillIds: string[]; collaboratorAgentIds: string[];
  initialProfile?: InitialProfile; imBindings?: string[];
}): CreateAgentRequest {
  const name = input.name.trim();
  const goal = input.goal.trim();
  const taskPlan = input.taskPlan.trim();
  return {
    name, description: goal, model: input.model, icon: input.icon, skillIds: input.skillIds,
    subagentAllowAgentIds: input.collaboratorAgentIds, dialogMainTitle: name, dialogSubTitle: goal,
    ...(input.initialProfile ? { initialProfile: input.initialProfile } : {}),
    ...(input.imBindings ? { imBindings: input.imBindings } : {}),
    identity: `# IDENTITY.md - Who Am I?\n\n- **Name:** ${profileText(name)}`,
    initialRole: [`# AGENTS.md - Your Workspace`, '', `## ${i18nService.t('employeeDistillGoal')}`, '', profileText(goal),
      ...(taskPlan ? ['', `## ${i18nService.t('employeeDistillTaskPlan')}`, '', profileText(taskPlan)] : [])].join('\n'),
  };
}
