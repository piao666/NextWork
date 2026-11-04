import { DistillationErrorCode, type InitialProfile, initialProfileSchema, ProfileFile } from '../../shared/agentDistillation/contracts';
import type { Agent, UpdateAgentRequest } from '../types/agent';
import { agentService } from './agent';
import { waitForAgentCollaborationSave } from './agentCollaboration';
import { unwrapDistillation } from './agentDistillation';
import type { Employee } from './employees';
import { i18nService } from './i18n';

export function getEmployeeInitialProfile(employee: Pick<Employee, 'employeeRole' | 'employeeUserInfo'>): InitialProfile {
  return initialProfileSchema.parse({
    ...(employee.employeeRole == null ? {} : { [ProfileFile.Agents]: employee.employeeRole }),
    ...(employee.employeeUserInfo == null ? {} : { [ProfileFile.User]: employee.employeeUserInfo }),
  });
}

export async function updateEmployeeProfile(agentId: string, employee: Employee, updates: UpdateAgentRequest): Promise<Agent | null> {
  const incoming = getEmployeeInitialProfile(employee);
  await waitForAgentCollaborationSave(agentId);
  const agent = await window.electron.agents.get(agentId);
  if (!agent || agent.presetId !== `market-${employee.id}`) {
    throw new Error(i18nService.t(`distillation.error.${DistillationErrorCode.NotFound}`));
  }
  const profile = await unwrapDistillation(window.electron.agents.distillation.readProfile(agentId));
  await unwrapDistillation(window.electron.agents.distillation.saveProfile({
    ...profile,
    marketEmployeeId: employee.id,
    files: {
      ...profile.files,
      ...incoming,
      [ProfileFile.Identity]: updates.identity ?? (profile.files[ProfileFile.Identity] || agent.identity),
      [ProfileFile.Soul]: updates.systemPrompt ?? (profile.files[ProfileFile.Soul] || agent.systemPrompt),
    },
    updates: {
      name: updates.name ?? agent.name,
      description: updates.description ?? agent.description,
      model: updates.model ?? agent.model,
      workingDirectory: agent.workingDirectory ?? '',
      icon: updates.icon ?? agent.icon,
      skillIds: updates.skillIds ?? agent.skillIds ?? [],
      subagentAllowAgentIds: agent.subagentAllowAgentIds ?? [],
      dialogMainTitle: updates.dialogMainTitle ?? agent.dialogMainTitle,
      dialogSubTitle: updates.dialogSubTitle ?? agent.dialogSubTitle,
      usageExample: updates.usageExample ?? agent.usageExample ?? '',
      quickCommands: updates.quickCommands ?? agent.quickCommands ?? [],
      marketUpdateTime: updates.marketUpdateTime ?? agent.marketUpdateTime ?? '',
      marketContentUpdateTime: updates.marketContentUpdateTime ?? agent.marketContentUpdateTime ?? '',
    },
  }));
  await agentService.refreshAgentConfiguration(agentId);
  console.log('[EmployeeUpdate] Profile applied', { employeeId: employee.id, agentId, files: Object.keys(incoming) });
  return window.electron.agents.get(agentId);
}
