import { normalizePersistedSkillKey } from '../store/slices/skillSlice';
import type { Agent } from '../types/agent';
import { isDefaultQuickCommand, resolveDefaultQuickCommandPrompt } from '../utils/agentQuickCommands';
import { agentService } from './agent';
import { coworkService } from './cowork';
import { getEmployeeInitialProfile } from './employeeProfile';
import { type Employee, employeesService } from './employees';
import { buildMarketEncryptedMeta, skillService } from './skill';

export interface EmployeeProtocolOpenRequest {
  employeeId: number;
  employeeName?: string;
}

export type EmployeeProtocolOpenResult =
  | { status: 'opened'; agent: Agent; installed: boolean; prefillPrompt?: string }
  | { status: 'notFoundInMarket' };

const getMarketPresetId = (employeeId: number) => `market-${employeeId}`;
const EMPLOYEE_PROTOCOL_FALLBACK_AVATAR = `${import.meta.env.BASE_URL}under.svg`;

const simplifyQuickCommands = (employee: Employee) =>
  [...(employee.quickCommands ?? [])]
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    .map(command => ({
      title: command.title,
      prompt: command.prompt,
      isDefault: isDefaultQuickCommand(command),
    }))
    .filter(command => command.title?.trim() && command.prompt?.trim());

const findInstalledAgent = async (employeeId: number): Promise<Agent | null> => {
  const presetId = getMarketPresetId(employeeId);
  const agents = await window.electron?.agents?.list();
  return agents?.find((agent: Agent) => agent.enabled && agent.presetId === presetId) ?? null;
};

const findEmployeeInList = (employees: Employee[], employeeId: number): Employee | null => (
  employees.find(item => item.id === employeeId) ?? null
);

const findMarketEmployee = async (employeeId: number): Promise<Employee | null> => {
  const cascadeNodes = await employeesService.fetchEmployeeCascade();
  return findEmployeeInList(employeesService.flattenCascadeEmployees(cascadeNodes), employeeId);
};

export const findMissingInstalledSkillIds = (
  requestedSkillIds: readonly string[],
  installedSkillKeys: readonly string[],
): string[] => {
  const installed = new Set(installedSkillKeys.map(normalizePersistedSkillKey));
  return [...new Set(requestedSkillIds.filter(Boolean))]
    .filter(skillId => !installed.has(normalizePersistedSkillKey(skillId)));
};

const installMissingSkills = async (skillIds: string[]): Promise<void> => {
  const uniqueSkillIds = [...new Set(skillIds.filter(Boolean))];
  if (uniqueSkillIds.length === 0) return;

  const installedResult = await window.electron?.skills?.list();
  const missingSkillIds = findMissingInstalledSkillIds(
    uniqueSkillIds,
    installedResult?.success && Array.isArray(installedResult.skills)
      ? installedResult.skills.map(skill => skill.skillKey || skill.id)
      : [],
  );
  if (missingSkillIds.length === 0) return;

  const { skills: marketplaceSkills } = await skillService.fetchMarketplaceSkills();
  for (const skillId of missingSkillIds) {
    const marketplaceSkill = marketplaceSkills.find(skill => skill.id === skillId);
    if (!marketplaceSkill?.url) {
      console.warn('[EmployeeProtocol] 未找到数字员工关联技能，跳过安装:', skillId);
      continue;
    }

    const downloadResult = await skillService.downloadSkill(
      marketplaceSkill.url,
      marketplaceSkill.id,
      buildMarketEncryptedMeta(marketplaceSkill),
    );
    if (!downloadResult.success) {
      console.warn('[EmployeeProtocol] 数字员工关联技能安装失败:', skillId, downloadResult.error);
      continue;
    }

    if (downloadResult.pendingInstallId) {
      await skillService.confirmInstall(downloadResult.pendingInstallId, 'install');
    }
  }
};

const createAgentFromEmployee = async (employee: Employee): Promise<Agent> => {
  await installMissingSkills(employee.skillIds ?? []);

  const agent = await agentService.createAgent({
    name: employee.name,
    description: employee.description,
    usageExample: employee.usageExample,
    systemPrompt: employee.systemPrompt || '',
    initialProfile: getEmployeeInitialProfile(employee),
    identity: employee.employeeIdentity || '',
    icon: employee.avatar?.trim() || EMPLOYEE_PROTOCOL_FALLBACK_AVATAR,
    skillIds: employee.skillIds || [],
    dialogMainTitle: employee.dialogMainTitle || '',
    dialogSubTitle: employee.dialogSubTitle || '',
    quickCommands: simplifyQuickCommands(employee),
    model: employee.defaultModel || '',
    presetId: getMarketPresetId(employee.id),
    marketUpdateTime: employee.updateTime,
    marketContentUpdateTime: employee.contentUpdateTime || employee.updateTime,
  });

  if (!agent) {
    throw new Error('数字员工下载失败，请稍后重试');
  }

  return agent;
};

const openAgentChat = async (agent: Agent): Promise<void> => {
  agentService.switchAgent(agent.id);
  await agentService.markAgentAsUsed(agent.id);
  coworkService.clearSession({ restoreAgentSkills: true });
};

class EmployeeProtocolService {
  async openEmployee(request: EmployeeProtocolOpenRequest): Promise<EmployeeProtocolOpenResult> {
    const employeeId = Number(request.employeeId);
    if (!Number.isFinite(employeeId) || employeeId <= 0) {
      throw new Error('数字员工参数无效');
    }

    const employee = await findMarketEmployee(employeeId);
    if (!employee) {
      return { status: 'notFoundInMarket' };
    }

    const installedAgent = await findInstalledAgent(employeeId);
    if (installedAgent) {
      await openAgentChat(installedAgent);
      return {
        status: 'opened',
        agent: installedAgent,
        installed: true,
        prefillPrompt: resolveDefaultQuickCommandPrompt(installedAgent.quickCommands),
      };
    }

    const agent = await createAgentFromEmployee(employee);
    await openAgentChat(agent);
    return {
      status: 'opened',
      agent,
      installed: false,
      prefillPrompt: resolveDefaultQuickCommandPrompt(agent.quickCommands),
    };
  }
}

export const employeeProtocolService = new EmployeeProtocolService();
