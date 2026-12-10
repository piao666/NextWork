import { AgentId, DefaultAgentProfile, LegacyAgentName, LegacyDefaultAgentProfile } from '@shared/agent';
import { replaceOpenClawBrandText } from '@shared/branding/openClawBrandText';

import { i18nService } from '../services/i18n';
import { replaceProductBrandDisplayText } from './brandSanitizer';

interface AgentDisplaySource {
  id: string;
  name?: string;
  icon?: string;
}

export const isDefaultAgentId = (agentId?: string | null): boolean => {
  return agentId?.trim() === AgentId.Main;
};

export const isDefaultAgentProfileName = (agent: Pick<AgentDisplaySource, 'id' | 'name'>): boolean => {
  if (!isDefaultAgentId(agent.id)) return false;
  const normalizedName = replaceProductBrandDisplayText(agent.name?.trim()).toLowerCase();
  return !normalizedName
    || normalizedName === LegacyAgentName.Main
    || normalizedName === DefaultAgentProfile.Name.toLowerCase()
    || normalizedName === LegacyDefaultAgentProfile.Name.toLowerCase();
};

export const getAgentDisplayName = (agent: Pick<AgentDisplaySource, 'id' | 'name'>): string => {
  if (isDefaultAgentProfileName(agent)) {
    return i18nService.t('defaultAgentDisplayName');
  }

  const normalizedName = agent.name?.trim();
  // 无名 agent 回退到原始 id，而 id 里可能带内部引擎名；这里过一道，别让它在侧边栏/搜索结果里露出来。
  return replaceOpenClawBrandText(normalizedName || agent.id);
};

export const getAgentDisplayNameById = (
  agentId: string,
  agents: Array<Pick<AgentDisplaySource, 'id' | 'name'>>,
): string | null => {
  const normalizedAgentId = agentId.trim();
  if (!normalizedAgentId) return null;

  const agent = agents.find((item) => item.id === normalizedAgentId);
  if (agent) return getAgentDisplayName(agent);

  if (isDefaultAgentId(normalizedAgentId)) {
    return i18nService.t('defaultAgentDisplayName');
  }

  return normalizedAgentId;
};

export const shouldUseDefaultAgentIcon = (agent: Pick<AgentDisplaySource, 'id' | 'icon'>): boolean => {
  return isDefaultAgentId(agent.id) && !agent.icon?.trim();
};
