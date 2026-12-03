import {
  AgentLegacyIdentityCleanupSkipReason,
  AgentLegacyIdentityCleanupStatus,
} from '@shared/agent';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { store } from '../store';
import { setAgents, setCurrentAgentId } from '../store/slices/agentSlice';
import {
  clearCurrentSession,
  setDraftHomeWorkingDirectory,
  setDraftKitIds,
  setDraftSkillIds,
} from '../store/slices/coworkSlice';
import { clearActiveSkills, setActiveSkillIds } from '../store/slices/skillSlice';
import type { Agent } from '../types/agent';
import { agentService } from './agent';
import {
  HOME_CONTEXT_KEY,
  readSessionModelMode,
  writeSessionModelMode,
} from './modelModePreference';

const makeAgent = (overrides: Partial<Agent> = {}): Agent => ({
  id: 'agent-1',
  name: 'Agent 1',
  description: '',
  systemPrompt: '',
  identity: '',
  model: '',
  workingDirectory: '',
  icon: '',
  skillIds: [],
  subagentAllowAgentIds: [],
  enabled: true,
  pinned: false,
  pinOrder: null,
  isDefault: false,
  source: 'custom',
  presetId: '',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

beforeEach(() => {
  store.dispatch(setAgents([]));
  store.dispatch(setCurrentAgentId('main'));
  store.dispatch(clearCurrentSession());
  store.dispatch(clearActiveSkills());
  vi.restoreAllMocks();
  delete (globalThis as { window?: unknown }).window;
});

describe('agentService.updateAgent', () => {
  test('keeps empty dialog subtitle instead of falling back to description', async () => {
    (globalThis as { window?: unknown }).window = {
      electron: {
        agents: {
          list: vi.fn().mockResolvedValue([
            makeAgent({
              description: 'Description from backend',
              dialogSubTitle: '',
            }),
          ]),
        },
      },
    };

    await agentService.loadAgents();

    expect(store.getState().agent.agents[0].dialogSubTitle).toBe('');
  });

  test('refreshes active skills when the current agent is saved', async () => {
    store.dispatch(setAgents([{
      id: 'agent-1',
      name: 'Agent 1',
      description: '',
      icon: '',
      model: '',
      workingDirectory: '',
      enabled: true,
      pinned: false,
      pinOrder: null,
      isDefault: false,
      source: 'custom',
      skillIds: [],
      subagentAllowAgentIds: [],
    }]));
    store.dispatch(setCurrentAgentId('agent-1'));

    (globalThis as { window?: unknown }).window = {
      electron: {
        agents: {
          update: vi.fn().mockResolvedValue(makeAgent({ skillIds: ['docx', 'web-search'] })),
        },
      },
    };

    await agentService.updateAgent('agent-1', { skillIds: ['docx', 'web-search'] });

    expect(store.getState().agent.agents[0].skillIds).toEqual(['docx', 'web-search']);
    expect(store.getState().skill.activeSkillIds).toEqual(['docx', 'web-search']);
  });

  test('does not clear active skills when only model is updated', async () => {
    store.dispatch(setAgents([{
      id: 'agent-1',
      name: 'Agent 1',
      description: '',
      icon: '',
      model: '',
      workingDirectory: '',
      enabled: true,
      pinned: false,
      pinOrder: null,
      isDefault: false,
      source: 'custom',
      skillIds: [],
      subagentAllowAgentIds: [],
    }]));
    store.dispatch(setCurrentAgentId('agent-1'));
    store.dispatch(setActiveSkillIds(['user-selected-skill']));

    (globalThis as { window?: unknown }).window = {
      electron: {
        agents: {
          update: vi.fn().mockResolvedValue(makeAgent({ model: 'new-model', skillIds: [] })),
        },
      },
    };

    await agentService.updateAgent('agent-1', { model: 'new-model' });

    // Active skills should remain untouched since skillIds was not in the update
    expect(store.getState().skill.activeSkillIds).toEqual(['user-selected-skill']);
  });

  test('does not replace active skills when another agent is saved', async () => {
    store.dispatch(setAgents([{
      id: 'agent-1',
      name: 'Agent 1',
      description: '',
      icon: '',
      model: '',
      workingDirectory: '',
      enabled: true,
      pinned: false,
      pinOrder: null,
      isDefault: false,
      source: 'custom',
      skillIds: ['docx'],
      subagentAllowAgentIds: [],
    }]));
    store.dispatch(setCurrentAgentId('agent-2'));
    store.dispatch(setActiveSkillIds(['xlsx']));

    (globalThis as { window?: unknown }).window = {
      electron: {
        agents: {
          update: vi.fn().mockResolvedValue(makeAgent({ skillIds: ['docx', 'web-search'] })),
        },
      },
    };

    await agentService.updateAgent('agent-1', { skillIds: ['docx', 'web-search'] });

    expect(store.getState().skill.activeSkillIds).toEqual(['xlsx']);
  });
});

describe('agentService.switchAgent', () => {
  test('preserves the target conversation presentation during a cross-agent session switch', () => {
    store.dispatch(setAgents([makeAgent({ id: 'agent-2' })]));

    agentService.switchAgent('agent-2', { targetSessionId: 'session-2' });

    expect(store.getState().agent.currentAgentId).toBe('agent-2');
    expect(store.getState().cowork.currentSession).toBeNull();
    expect(store.getState().cowork.sessionNavigationTargetId).toBe('session-2');
  });

  test('clears a stale navigation target for a plain agent switch', () => {
    store.dispatch(clearCurrentSession({ sessionNavigationTargetId: 'session-2' }));

    agentService.switchAgent('main');

    expect(store.getState().cowork.sessionNavigationTargetId).toBeNull();
  });

  test('clears home draft capabilities before switching agents', () => {
    store.dispatch(setDraftKitIds({ draftKey: '__home__', kitIds: ['kit-1'] }));
    store.dispatch(setDraftSkillIds({ draftKey: '__home__', skillIds: ['skill-1'] }));

    agentService.switchAgent('main');

    expect(store.getState().cowork.draftKitIds.__home__).toBeUndefined();
    expect(store.getState().cowork.draftSkillIds.__home__).toBeUndefined();
  });

  // 2026-11-28 测试反馈：首页选了工作目录、没发消息、切到定时任务菜单再新建对话，
  // 选的目录丢了 —— 原因是它存在 CoworkView 的组件状态里，切菜单时组件被卸载。
  test('switchAgent keeps a home working directory picked for the same agent', () => {
    // handleNewChat 走的是 switchAgent(main)：用户刚选好目录就点「新建对话」，不能清掉。
    store.dispatch(setCurrentAgentId('main'));
    store.dispatch(setDraftHomeWorkingDirectory({ agentId: 'main', workingDirectory: 'D:\\test' }));

    agentService.switchAgent('main');

    expect(store.getState().cowork.draftHomeWorkingDirectories.main).toBe('D:\\test');
  });

  test('switchAgent clears the home working directory picked for the previous agent', () => {
    // 与其它首页草稿同一口径：换员工就清掉，不带给下一个员工。
    store.dispatch(setCurrentAgentId('main'));
    store.dispatch(setDraftHomeWorkingDirectory({ agentId: 'main', workingDirectory: 'D:\\test' }));

    agentService.switchAgent('agent-2');

    expect(store.getState().cowork.draftHomeWorkingDirectories.main).toBeUndefined();
  });

  test('clears the one-session home model preference before switching agents', () => {
    const values = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
    };
    writeSessionModelMode(HOME_CONTEXT_KEY, 'auto');

    agentService.switchAgent('agent-2');

    expect(readSessionModelMode(HOME_CONTEXT_KEY)).toBeNull();
  });
});

describe('agentService.cleanupLegacyIdentityBlock', () => {
  test('delegates cleanup to the preload agents API', async () => {
    const cleanupLegacyIdentityBlock = vi.fn().mockResolvedValue({
      status: AgentLegacyIdentityCleanupStatus.Skipped,
      reason: AgentLegacyIdentityCleanupSkipReason.NoLegacyBlock,
    });
    (globalThis as { window?: unknown }).window = {
      electron: {
        agents: {
          cleanupLegacyIdentityBlock,
        },
      },
    };

    const result = await agentService.cleanupLegacyIdentityBlock('agent-1');

    expect(cleanupLegacyIdentityBlock).toHaveBeenCalledWith('agent-1');
    expect(result).toEqual({
      status: AgentLegacyIdentityCleanupStatus.Skipped,
      reason: AgentLegacyIdentityCleanupSkipReason.NoLegacyBlock,
    });
  });

  test('returns failed when cleanup API is unavailable', async () => {
    (globalThis as { window?: unknown }).window = {
      electron: {
        agents: {},
      },
    };

    const result = await agentService.cleanupLegacyIdentityBlock('agent-1');

    expect(result.status).toBe(AgentLegacyIdentityCleanupStatus.Failed);
  });
});
