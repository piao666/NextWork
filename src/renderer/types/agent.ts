import type { InitialProfile } from '../../shared/agentDistillation/contracts';

export type AgentSource = 'custom' | 'preset';

export interface QuickCommand {
  title: string;
  prompt: string;
  isDefault?: boolean;
}

export interface Agent {
  id: string;
  name: string;
  description: string;
  usageExample?: string;
  systemPrompt: string;
  identity: string;
  model: string;
  workingDirectory: string;
  icon: string;
  skillIds: string[];
  subagentAllowAgentIds: string[];
  enabled: boolean;
  pinned: boolean;
  pinOrder?: number | null;
  sortOrder?: number | null;
  isDefault: boolean;
  source: AgentSource;
  presetId: string;
  dialogMainTitle?: string;
  dialogSubTitle?: string;
  quickCommands?: QuickCommand[];
  lastUsedAt?: number | null;
  sidebarReadAt?: number | null;
  agentsViewReadAt?: number | null;
  createdAt: number;
  updatedAt: number;
  marketUpdateTime?: string;
  marketContentUpdateTime?: string;
}

export interface PresetAgent {
  id: string;
  name: string;
  nameEn: string;
  icon: string;
  description: string;
  descriptionEn: string;
  identity: string;
  identityEn: string;
  systemPrompt: string;
  systemPromptEn: string;
  skillIds: string[];
  installed?: boolean;
}

export interface CreateAgentRequest {
  initialRole?: string;
  initialProfile?: InitialProfile;
  imBindings?: string[];
  id?: string;
  name: string;
  description?: string;
  usageExample?: string;
  systemPrompt?: string;
  identity?: string;
  model?: string;
  workingDirectory?: string;
  icon?: string;
  skillIds?: string[];
  subagentAllowAgentIds?: string[];
  source?: string;
  presetId?: string;
  dialogMainTitle?: string;
  dialogSubTitle?: string;
  quickCommands?: QuickCommand[];
  defaultModel?: string;
  marketUpdateTime?: string;
  marketContentUpdateTime?: string;
}

export interface UpdateAgentRequest {
  name?: string;
  description?: string;
  usageExample?: string;
  systemPrompt?: string;
  identity?: string;
  model?: string;
  workingDirectory?: string;
  icon?: string;
  skillIds?: string[];
  subagentAllowAgentIds?: string[];
  enabled?: boolean;
  pinned?: boolean;
  dialogMainTitle?: string;
  dialogSubTitle?: string;
  quickCommands?: QuickCommand[];
  marketUpdateTime?: string;
  marketContentUpdateTime?: string;
  sortOrder?: number | null;
}
