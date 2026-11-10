import { createSlice, PayloadAction } from '@reduxjs/toolkit';

import { latestAgentUsageAt } from '../../utils/agentUsageOrder';
import { normalizePersistedSkillKeys } from './skillSlice';

interface AgentSummary {
  id: string;
  name: string;
  description: string;
  usageExample?: string;
  systemPrompt?: string;
  identity?: string;
  icon: string;
  model: string;
  workingDirectory: string;
  enabled: boolean;
  pinned: boolean;
  pinOrder?: number | null;
  sortOrder?: number | null;
  isDefault: boolean;
  source: 'custom' | 'preset';
  presetId?: string;
  skillIds: string[];
  dialogMainTitle?: string;
  dialogSubTitle?: string;
  quickCommands?: Array<{ title: string; prompt: string; isDefault?: boolean }>;
  lastUsedAt?: number | null;
  sidebarReadAt?: number | null;
  agentsViewReadAt?: number | null;
  createdAt?: number;
  updatedAt?: number;
  marketUpdateTime?: string;
  marketContentUpdateTime?: string;
  subagentAllowAgentIds: string[];
}

interface AgentState {
  agents: AgentSummary[];
  currentAgentId: string;
  loading: boolean;
}

const initialState: AgentState = {
  agents: [],
  currentAgentId: 'main',
  loading: false,
};

const agentSlice = createSlice({
  name: 'agent',
  initialState,
  reducers: {
    setAgents(state, action: PayloadAction<AgentSummary[]>) {
      const previousAgents = new Map(state.agents.map(agent => [agent.id, agent]));
      state.agents = action.payload.map(agent => ({
        ...agent,
        lastUsedAt: latestAgentUsageAt(previousAgents.get(agent.id), agent),
        skillIds: normalizePersistedSkillKeys(agent.skillIds),
      }));
      // 当前选中的数字员工可能已经被删掉了（删除动作来自别处，或者列表是外部刷新的）：
      // 留在它上面会让新会话落成一条孤儿会话，引擎随后必然报 patch 失败 —— 2026-09-21
      // 线上那句 `Session patch failed unexpectedly. Retry the request.` 就是这么来的。
      // 列表为空时不动：那是还没加载出来的中间态，不能拿它判定 agent 不存在。
      if (
        state.currentAgentId !== 'main'
        && action.payload.length > 0
        && !action.payload.some((agent) => agent.id === state.currentAgentId)
      ) {
        state.currentAgentId = 'main';
      }
    },

    setCurrentAgentId(state, action: PayloadAction<string>) {
      state.currentAgentId = action.payload;
    },

    setLoading(state, action: PayloadAction<boolean>) {
      state.loading = action.payload;
    },

    addAgent(state, action: PayloadAction<AgentSummary>) {
      state.agents.push(action.payload);
    },

    updateAgent(state, action: PayloadAction<{ id: string; updates: Partial<AgentSummary> }>) {
      const index = state.agents.findIndex((a) => a.id === action.payload.id);
      if (index !== -1) {
        state.agents[index] = {
          ...state.agents[index],
          ...action.payload.updates,
          lastUsedAt: latestAgentUsageAt(state.agents[index], action.payload.updates),
        };
      }
    },

    removeAgent(state, action: PayloadAction<string>) {
      state.agents = state.agents.filter((a) => a.id !== action.payload);
      if (state.currentAgentId === action.payload) {
        state.currentAgentId = 'main';
      }
    },
  },
});

export const {
  setAgents,
  setCurrentAgentId,
  setLoading,
  addAgent,
  updateAgent,
  removeAgent,
} = agentSlice.actions;

export default agentSlice.reducer;
