import {
  AgentId,
  type AgentLegacyIdentityCleanupResult,
  AgentLegacyIdentityCleanupStatus,
} from '@shared/agent';
import { DefaultAgentAvatarIcon } from '@shared/agent/avatar';
import type { InitialProfile } from '@shared/agentDistillation/contracts';

import { isScheduledTaskSession } from '../components/agentSidebar/scheduledTaskSession';
import { store } from '../store';
import {
  addAgent,
  removeAgent,
  setAgents,
  setCurrentAgentId,
  setLoading,
  updateAgent as updateAgentAction,
} from '../store/slices/agentSlice';
import {
  clearCurrentSession,
  clearDraftAttachments,
  clearDraftSelectedTextSnippets,
  setDraftHomeWorkingDirectory,
  setDraftKitIds,
  setDraftPrompt,
  setDraftSkillIds,
} from '../store/slices/coworkSlice';
import { clearAgentSelectedModel } from '../store/slices/modelSlice';
import { clearActiveSkills, setActiveSkillIds } from '../store/slices/skillSlice';
import type { Agent, PresetAgent } from '../types/agent';
import { getAgentDisplayName } from '../utils/agentDisplay';
import { sanitizeBrandText, sanitizeQuickCommands } from '../utils/brandText';
import { forgetSessionModelMode, HOME_CONTEXT_KEY } from './modelModePreference';

const toAgentSummary = (agent: Agent) => {
  const skillIds = agent.skillIds ?? [];
  return {
    id: agent.id,
    name: agent.id === AgentId.Main ? getAgentDisplayName(agent) : sanitizeBrandText(agent.name),
    description: sanitizeBrandText(agent.description),
    usageExample: sanitizeBrandText(agent.usageExample),
    systemPrompt: sanitizeBrandText(agent.systemPrompt),
    identity: sanitizeBrandText(agent.identity),
    icon: agent.icon,
    model: agent.model ?? '',
    workingDirectory: agent.workingDirectory ?? '',
    enabled: agent.enabled,
    pinned: agent.pinned ?? false,
    pinOrder: agent.pinOrder ?? null,
    sortOrder: agent.sortOrder ?? null,
    isDefault: agent.isDefault,
    source: agent.source,
    presetId: agent.presetId,
    skillIds,
    subagentAllowAgentIds: agent.subagentAllowAgentIds ?? [],
    dialogMainTitle: agent.id === AgentId.Main
      ? sanitizeBrandText(agent.dialogMainTitle)
      : sanitizeBrandText(agent.dialogMainTitle || agent.name),
    dialogSubTitle: agent.id === AgentId.Main
      ? sanitizeBrandText(agent.dialogSubTitle)
      : sanitizeBrandText(agent.dialogSubTitle),
    quickCommands: sanitizeQuickCommands(agent.quickCommands),
    lastUsedAt: agent.lastUsedAt,
    sidebarReadAt: agent.sidebarReadAt ?? null,
    agentsViewReadAt: agent.agentsViewReadAt ?? null,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    marketUpdateTime: agent.marketUpdateTime,
    marketContentUpdateTime: agent.marketContentUpdateTime,
  };
};

type AgentSummary = ReturnType<typeof toAgentSummary>;

export const getMarketEmployeeId = (presetId?: string): number | null => {
  const match = /^market-(\d+)$/.exec(presetId?.trim() ?? '');
  if (!match) return null;
  return Number(match[1]);
};

const shouldRepairMarketAvatar = (agent: AgentSummary): boolean => {
  return getMarketEmployeeId(agent.presetId) !== null
    && (!agent.icon?.trim() || agent.icon === DefaultAgentAvatarIcon);
};

const canRefreshMarketAvatar = (): boolean => {
  const { auth, login } = store.getState();
  return !auth.isLoading && (auth.isLoggedIn || login.isLoggedIn);
};

const syncActiveSkillsForCurrentAgent = (agentId: string, skillIds: string[]): void => {
  if (store.getState().agent.currentAgentId !== agentId) {
    return;
  }

  // 定时任务会话一律不带技能（口径与 CoworkPromptInput 的 draftIsScheduledTaskSession
  // 一致，见那里的注释）：哪怕用户刚在「我的员工」页改了这个员工的技能配置，
  // 只要当前视图是定时任务会话，就不能把绑定技能推给输入框 —— 那会在界面上
  // 凭空亮出技能 chip，并作为 Selected skills 注进引擎。
  const currentSession = store.getState().cowork.currentSession;
  const inScheduledTaskSession = isScheduledTaskSession(
    currentSession?.scheduledTaskId,
    currentSession?.title ?? '',
    currentSession?.parentSessionId,
  );

  if (skillIds.length > 0 && !inScheduledTaskSession) {
    store.dispatch(setActiveSkillIds(skillIds));
  } else {
    store.dispatch(clearActiveSkills());
  }
};

interface SwitchAgentOptions {
  targetSessionId?: string;
}

class AgentService {
  private isRepairingMarketAvatars = false;
  private refreshingMarketAvatarAgentIds = new Set<string>();

  private sanitizeAgentRequest<T extends {
    name?: string;
    description?: string;
    usageExample?: string;
    systemPrompt?: string;
    identity?: string;
    dialogMainTitle?: string;
    dialogSubTitle?: string;
    quickCommands?: Array<{ title: string; prompt: string; isDefault?: boolean }>;
  }>(request: T): T {
    return {
      ...request,
      ...(request.name !== undefined ? { name: sanitizeBrandText(request.name) } : {}),
      ...(request.description !== undefined ? { description: sanitizeBrandText(request.description) } : {}),
      ...(request.usageExample !== undefined ? { usageExample: sanitizeBrandText(request.usageExample) } : {}),
      ...(request.systemPrompt !== undefined ? { systemPrompt: sanitizeBrandText(request.systemPrompt) } : {}),
      ...(request.identity !== undefined ? { identity: sanitizeBrandText(request.identity) } : {}),
      ...(request.dialogMainTitle !== undefined ? { dialogMainTitle: sanitizeBrandText(request.dialogMainTitle) } : {}),
      ...(request.dialogSubTitle !== undefined ? { dialogSubTitle: sanitizeBrandText(request.dialogSubTitle) } : {}),
      ...(request.quickCommands !== undefined ? { quickCommands: sanitizeQuickCommands(request.quickCommands) } : {}),
    };
  }

  async loadAgents(): Promise<void> {
    store.dispatch(setLoading(true));
    try {
      const agents = await window.electron?.agents?.list();
      if (agents) {
        const mappedAgents = agents.map(toAgentSummary);
        store.dispatch(setAgents(mappedAgents));
        void this.repairMarketAgentAvatars(mappedAgents);
      }
    } catch (error) {
      console.error('Failed to load agents:', error);
    } finally {
      store.dispatch(setLoading(false));
    }
  }

  async refreshAgentUsage(): Promise<void> {
    const accountGeneration = store.getState().auth.accountGeneration;
    try {
      const agents = await window.electron?.agents?.list?.();
      if (!agents || store.getState().auth.accountGeneration !== accountGeneration) return;
      const currentAgents = new Map(store.getState().agent.agents.map(agent => [agent.id, agent]));
      for (const agent of agents) {
        const current = currentAgents.get(agent.id);
        if (!current || (current.createdAt && agent.createdAt && current.createdAt !== agent.createdAt)) continue;
        if ((agent.lastUsedAt ?? 0) > (current.lastUsedAt ?? 0)) {
          store.dispatch(updateAgentAction({ id: agent.id, updates: { lastUsedAt: agent.lastUsedAt } }));
        }
      }
    } catch (error) {
      console.warn('[AgentService] Failed to refresh agent usage:', error);
    }
  }

  async refreshAgentConfiguration(agentId: string): Promise<void> {
    await this.loadAgents();
    const agent = store.getState().agent.agents.find(item => item.id === agentId);
    if (agent) syncActiveSkillsForCurrentAgent(agent.id, agent.skillIds ?? []);
  }

  private async repairMarketAgentAvatars(agents: AgentSummary[]): Promise<void> {
    if (this.isRepairingMarketAvatars || !canRefreshMarketAvatar()) return;

    const agentsToRepair = agents.filter(shouldRepairMarketAvatar);
    if (agentsToRepair.length === 0) return;

    this.isRepairingMarketAvatars = true;
    try {
      const { employeeMarketService } = await import('./employeeMarket');
      const accountGeneration = store.getState().auth.accountGeneration;

      let repairedCount = 0;
      for (const agent of agentsToRepair) {
        const employeeId = getMarketEmployeeId(agent.presetId);
        if (employeeId === null) continue;

        const employee = await employeeMarketService.fetchDetail(employeeId).catch(error => {
          console.warn('[AgentService] Avatar detail unavailable:', employeeId, error);
          return null;
        });
        if (store.getState().auth.accountGeneration !== accountGeneration) return;
        const avatar = employee?.avatar?.trim();
        if (!avatar) continue;

        const updated = await window.electron?.agents?.update(agent.id, { icon: avatar });
        if (updated) {
          store.dispatch(updateAgentAction({
            id: updated.id,
            updates: toAgentSummary(updated),
          }));
          repairedCount += 1;
        }
      }

      if (repairedCount > 0) {
        console.log(`[AgentService] repaired ${repairedCount} market agent avatar(s)`);
      }
    } catch (error) {
      console.warn('[AgentService] failed to repair market agent avatars:', error);
    } finally {
      this.isRepairingMarketAvatars = false;
    }
  }

  async refreshMarketAgentAvatar(agentId: string): Promise<boolean> {
    if (!canRefreshMarketAvatar()) {
      return false;
    }

    const agent = store.getState().agent.agents.find(item => item.id === agentId);
    const employeeId = agent ? getMarketEmployeeId(agent.presetId) : null;
    if (employeeId === null || this.refreshingMarketAvatarAgentIds.has(agentId)) {
      return false;
    }

    this.refreshingMarketAvatarAgentIds.add(agentId);
    try {
      const { employeeMarketService } = await import('./employeeMarket');
      const accountGeneration = store.getState().auth.accountGeneration;
      const avatar = (await employeeMarketService.fetchDetail(employeeId, true)).avatar?.trim();
      if (store.getState().auth.accountGeneration !== accountGeneration) return false;
      if (!avatar) return false;

      const updated = await window.electron?.agents?.update(agentId, { icon: avatar });
      if (!updated) return false;

      store.dispatch(updateAgentAction({
        id: updated.id,
        updates: toAgentSummary(updated),
      }));
      console.log(`[AgentService] refreshed market avatar for agent ${agentId}`);
      return true;
    } catch (error) {
      console.warn('[AgentService] failed to refresh market agent avatar:', error);
      return false;
    } finally {
      this.refreshingMarketAvatarAgentIds.delete(agentId);
    }
  }

  async createAgent(request: {
    name: string;
    initialRole?: string;
    initialProfile?: InitialProfile;
    imBindings?: string[];
    description?: string;
    usageExample?: string;
    systemPrompt?: string;
    identity?: string;
    model?: string;
    workingDirectory?: string;
    icon?: string;
    skillIds?: string[];
    subagentAllowAgentIds?: string[];
    dialogMainTitle?: string;
    dialogSubTitle?: string;
    quickCommands?: Array<{ title: string; prompt: string; isDefault?: boolean }>;
    presetId?: string;
    marketUpdateTime?: string;
    marketContentUpdateTime?: string;
  }): Promise<Agent | null> {
    try {
      const agent = await window.electron?.agents?.create(this.sanitizeAgentRequest(request));
      if (agent) {
        store.dispatch(addAgent(toAgentSummary(agent)));
        return agent;
      }
      return null;
    } catch (error) {
      console.error('Failed to create agent:', error);
      return null;
    }
  }

  async updateAgent(id: string, updates: {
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
    quickCommands?: Array<{ title: string; prompt: string; isDefault?: boolean }>;
    marketUpdateTime?: string;
    marketContentUpdateTime?: string;
    sortOrder?: number | null;
  }): Promise<Agent | null> {
    try {
      const agent = await window.electron?.agents?.update(id, this.sanitizeAgentRequest(updates));
      if (agent) {
        const skillIds = agent.skillIds ?? [];
        store.dispatch(updateAgentAction({
          id: agent.id,
          updates: toAgentSummary(agent),
        }));
        // Only sync active skills when skillIds were explicitly updated,
        // to avoid clearing user's temporary skill selection on unrelated
        // updates (e.g. model change).
        if ('skillIds' in updates) {
          syncActiveSkillsForCurrentAgent(agent.id, skillIds);
        }
        return agent;
      }
      return null;
    } catch (error) {
      console.error('Failed to update agent:', error);
      return null;
    }
  }

  async reorderAgents(agentIds: string[]): Promise<boolean> {
    try {
      const agents = await window.electron?.agents?.reorder(agentIds);
      if (!agents) return false;
      const mappedAgents = agents.map(toAgentSummary);
      store.dispatch(setAgents(mappedAgents));
      return true;
    } catch (error) {
      console.error('Failed to reorder agents:', error);
      return false;
    }
  }

  async cleanupLegacyIdentityBlock(id: string): Promise<AgentLegacyIdentityCleanupResult> {
    try {
      const api = window.electron?.agents?.cleanupLegacyIdentityBlock;
      if (!api) {
        return {
          status: AgentLegacyIdentityCleanupStatus.Failed,
          error: 'Agent legacy identity cleanup API is unavailable',
        };
      }
      return await api(id);
    } catch (error) {
      console.warn('Failed to clean legacy agent identity block:', error);
      return {
        status: AgentLegacyIdentityCleanupStatus.Failed,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async deleteAgent(id: string): Promise<boolean> {
    try {
      const wasCurrentAgent = store.getState().agent.currentAgentId === id;
      const deleted = await window.electron?.agents?.delete(id);
      if (!deleted) {
        return false;
      }
      store.dispatch(removeAgent(id));
      store.dispatch(clearAgentSelectedModel(id));
      if (wasCurrentAgent) {
        this.switchAgent(AgentId.Main);
        const { coworkService } = await import('./cowork');
        coworkService.loadSessions(AgentId.Main);
      }
      return true;
    } catch (error) {
      console.error('Failed to delete agent:', error);
      return false;
    }
  }

  async getPresets(): Promise<PresetAgent[]> {
    try {
      const presets = await window.electron?.agents?.presets();
      return presets ?? [];
    } catch (error) {
      console.error('Failed to get presets:', error);
      return [];
    }
  }

  async getPresetTemplates(): Promise<PresetAgent[]> {
    try {
      const presets = await window.electron?.agents?.presetTemplates();
      return presets ?? [];
    } catch (error) {
      console.error('Failed to get preset agent templates:', error);
      return [];
    }
  }

  async addPreset(presetId: string): Promise<Agent | null> {
    try {
      const agent = await window.electron?.agents?.addPreset(presetId);
      if (agent) {
        store.dispatch(addAgent(toAgentSummary(agent)));
        return agent;
      }
      return null;
    } catch (error) {
      console.error('Failed to add preset agent:', error);
      return null;
    }
  }

  switchAgent(agentId: string, options: SwitchAgentOptions = {}): void {
    // 换员工 = 换「新建对话」上下文，这一步要在最前面取值：下面会 dispatch
    // setCurrentAgentId，之后再读就是新值了。
    const previousAgentId = store.getState().agent.currentAgentId;
    // 切换前先清空当前 session 的草稿，防止组件卸载重挂载后恢复旧内容
    const currentSessionId = store.getState().cowork.currentSessionId;
    if (currentSessionId) {
      store.dispatch(setDraftPrompt({ sessionId: currentSessionId, draft: '' }));
      store.dispatch(clearDraftAttachments(currentSessionId));
      store.dispatch(clearDraftSelectedTextSnippets(currentSessionId));
    }
    // 同时清空 home 草稿，防止中间状态恢复
    store.dispatch(setDraftPrompt({ sessionId: '__home__', draft: '' }));
    store.dispatch(clearDraftAttachments('__home__'));
    store.dispatch(clearDraftSelectedTextSnippets('__home__'));
    store.dispatch(setDraftKitIds({ draftKey: '__home__', kitIds: [] }));
    store.dispatch(setDraftSkillIds({ draftKey: '__home__', skillIds: [] }));
    // 首页手选的工作目录跟其它首页草稿同一口径：换员工就清掉，不带给下一个员工。
    // ⚠️ 只在员工真的换了时清：handleNewChat 也会走这里调 switchAgent(main)，
    // 用户刚在首页选好目录就点「新建对话」时，不能把他选的目录清掉。
    if (previousAgentId !== agentId) {
      store.dispatch(setDraftHomeWorkingDirectory({ agentId: previousAgentId, workingDirectory: '' }));
    }

    store.dispatch(setCurrentAgentId(agentId));
    // 「新建对话」上下文的模型模式记录（HOME_CONTEXT_KEY）跟着上下文一起换：
    // 2026-10-26 起这个上下文的模型默认由**当前员工配置的模型**决定，上一个员工
    // （或换人之前在首页手选的模型 / 拨的 auto）的意图留下来就会串给新员工 ——
    // 用户报的「选了数字员工，模型却是 auto」正是这个形状。老会话不受影响：
    // 它们的模式记录挂在 sessionId 上，override 也在会话自己身上。
    if (previousAgentId !== agentId) {
      forgetSessionModelMode(HOME_CONTEXT_KEY);
    }
    store.dispatch(clearCurrentSession(options.targetSessionId
      ? { sessionNavigationTargetId: options.targetSessionId }
      : undefined));
    const agent = store.getState().agent.agents.find((a) => a.id === agentId);
    console.log('[SkillSync] switchAgent', {
      agentId,
      agentName: agent?.name,
      agentSkillIds: agent?.skillIds ?? null,
      restoring: Boolean(agent?.skillIds?.length),
    });
    if (agent?.skillIds?.length) {
      store.dispatch(setActiveSkillIds(agent.skillIds));
    } else {
      store.dispatch(clearActiveSkills());
    }
  }

  async markAgentAsUsed(agentId: string): Promise<void> {
    if (agentId === AgentId.Main) return;
    const now = Date.now();
    store.dispatch(updateAgentAction({
      id: agentId,
      updates: { lastUsedAt: now },
    }));
    try {
      const marked = await window.electron?.agents?.markAsUsed(agentId);
      if (!marked) {
        console.warn('Agent markAsUsed IPC did not persist the update:', agentId);
      }
    } catch (error) {
      console.error('Failed to mark agent as used:', error);
    }
  }

  /** 标记数字员工已读（任一入口点击即整体已读：同步清除 sidebar / agentsView 两处红点，不影响 lastUsedAt 排序） */
  async markAgentReadAtEntry(agentId: string, entry: 'sidebar' | 'agentsView'): Promise<void> {
    if (agentId === AgentId.Main) return;
    const now = Date.now();
    store.dispatch(updateAgentAction({
      id: agentId,
      updates: { sidebarReadAt: now, agentsViewReadAt: now },
    }));
    try {
      const marked = await window.electron?.agents?.markReadAtEntry(agentId, entry);
      if (!marked) {
        console.warn('Agent markReadAtEntry IPC did not persist the update:', agentId, entry);
      }
    } catch (error) {
      console.error('Failed to mark agent read at entry:', error);
    }
  }
}

export const agentService = new AgentService();
