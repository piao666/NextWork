import { describe, expect, test } from 'vitest';

import agentReducer, { setAgents, setCurrentAgentId } from './agentSlice';

const buildAgent = (id: string) => ({
  id,
  name: id,
  description: '',
  icon: '',
  model: '',
  workingDirectory: '',
  enabled: true,
  pinned: false,
  isDefault: false,
  source: 'custom' as const,
  skillIds: [] as string[],
  subagentAllowAgentIds: [] as string[],
});

const asSummaries = (ids: string[]) => ids.map(buildAgent);

describe('setAgents 归一 currentAgentId', () => {
  test('当前选中的数字员工已经不在列表里时回落 main', () => {
    // 复刻 2026-09-21 的现场：数字员工在别处被删掉（删除动作不经过本窗口），
    // renderer 的 currentAgentId 还指着它，接着新建的会话就会落到一个引擎
    // 打不通的 agent 上 —— 报 `Session patch failed unexpectedly`。
    let state = agentReducer(undefined, { type: 'init' });
    state = agentReducer(state, setCurrentAgentId('zz-237384'));

    state = agentReducer(state, setAgents(asSummaries(['main', 'ee572c16'])));

    expect(state.currentAgentId).toBe('main');
  });

  test('列表里还有该 agent 时保持不动', () => {
    let state = agentReducer(undefined, { type: 'init' });
    state = agentReducer(state, setCurrentAgentId('agent-2'));

    state = agentReducer(state, setAgents(asSummaries(['main', 'agent-2'])));

    expect(state.currentAgentId).toBe('agent-2');
  });

  test('列表为空时不判定 —— 那是还没加载出来的中间态', () => {
    let state = agentReducer(undefined, { type: 'init' });
    state = agentReducer(state, setCurrentAgentId('agent-2'));

    state = agentReducer(state, setAgents([]));

    expect(state.currentAgentId).toBe('agent-2');
  });

  test('停在 main 上时不受列表内容影响', () => {
    let state = agentReducer(undefined, { type: 'init' });

    state = agentReducer(state, setAgents(asSummaries(['main', 'agent-2'])));

    expect(state.currentAgentId).toBe('main');
  });
});

test('normalizes confirmed historic skill IDs when agents are loaded', () => {
  const legacyAgent = {
    ...buildAgent('agent-1'),
    skillIds: ['remotion', 'technology-news-search', 'remotion-best-practices'],
  };

  const state = agentReducer(undefined, setAgents([legacyAgent]));

  expect(state.agents[0].skillIds).toEqual([
    'remotion-best-practices',
    'technology-search',
  ]);
});