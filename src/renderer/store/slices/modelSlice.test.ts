import { describe, expect, test } from 'vitest';

import type { Model } from './modelSlice';
import modelReducer, {
  clearAgentSelectedModel,
  clearServerModels,
  selectAgentSelectedModel,
  setAvailableModels,
  setDefaultSelectedModel,
  setSelectedModel,
  setServerModels,
} from './modelSlice';

const modelA: Model = { id: 'gpt-4o', name: 'GPT-4o', providerKey: 'openai' };
const modelB: Model = { id: 'glm-5.1', name: 'GLM 5.1', providerKey: 'zhipu' };
const modelC: Model = { id: 'claude-3-sonnet', name: 'Claude 3 Sonnet', providerKey: 'anthropic' };
const serverModel: Model = { id: 'server-model', name: 'Server Model', providerKey: 'lobsterai-server', isServerModel: true };
const lockedServerModel: Model = { ...serverModel, accessible: false };
const customKimiModel: Model = { id: 'kimi-k2.6', name: 'Kimi K2.6', providerKey: 'moonshot' };
const serverKimiModel: Model = { id: 'kimi-k2.6', name: 'Kimi K2.6', providerKey: 'lobsterai-server', isServerModel: true };

function makeState(overrides?: Partial<ReturnType<typeof modelReducer>>) {
  const base = modelReducer(undefined, { type: 'init' });
  return { ...base, ...overrides };
}

describe('setSelectedModel', () => {
  test('writes per-agent model to map', () => {
    const state = modelReducer(undefined, setSelectedModel({ agentId: 'agent-1', model: modelA }));
    expect(state.selectedModelByAgent['agent-1']).toEqual(modelA);
  });

  test('overwrites existing per-agent model', () => {
    let state = modelReducer(undefined, setSelectedModel({ agentId: 'agent-1', model: modelA }));
    state = modelReducer(state, setSelectedModel({ agentId: 'agent-1', model: modelB }));
    expect(state.selectedModelByAgent['agent-1']).toEqual(modelB);
  });

  test('independent per-agent entries', () => {
    let state = modelReducer(undefined, setSelectedModel({ agentId: 'agent-1', model: modelA }));
    state = modelReducer(state, setSelectedModel({ agentId: 'agent-2', model: modelB }));
    expect(state.selectedModelByAgent['agent-1']).toEqual(modelA);
    expect(state.selectedModelByAgent['agent-2']).toEqual(modelB);
  });
});

describe('setDefaultSelectedModel', () => {
  test('sets app-level default model', () => {
    const state = modelReducer(undefined, setDefaultSelectedModel(modelB));
    expect(state.defaultSelectedModel).toEqual(modelB);
  });

  test('ignores an empty model during startup', () => {
    const initialState = modelReducer(undefined, { type: 'init' });
    const state = modelReducer(initialState, setDefaultSelectedModel(undefined));

    expect(state).toEqual(initialState);
  });
});

describe('clearAgentSelectedModel', () => {
  test('removes agent entry from map', () => {
    let state = modelReducer(undefined, setSelectedModel({ agentId: 'agent-1', model: modelA }));
    state = modelReducer(state, clearAgentSelectedModel('agent-1'));
    expect(state.selectedModelByAgent['agent-1']).toBeUndefined();
  });

  test('no-op for non-existent agent', () => {
    const state = modelReducer(undefined, clearAgentSelectedModel('non-existent'));
    expect(Object.keys(state.selectedModelByAgent)).toHaveLength(0);
  });
});

describe('setAvailableModels', () => {
  test('re-matches per-agent custom models when available models change', () => {
    // Set up: agent has a custom model selected.
    let state = modelReducer(undefined, setSelectedModel({ agentId: 'agent-1', model: modelA }));

    // Update available models; the custom model is still present with an updated name.
    const updatedModelA: Model = { ...modelA, name: 'GPT-4o (Updated)' };
    state = modelReducer(state, setAvailableModels([updatedModelA, modelB]));

    expect(state.selectedModelByAgent['agent-1'].name).toBe('GPT-4o (Updated)');
  });

  test('removes per-agent model when it is no longer available', () => {
    let state = modelReducer(undefined, setSelectedModel({ agentId: 'agent-1', model: modelA }));

    // Update available models — modelA removed
    state = modelReducer(state, setAvailableModels([modelB, modelC]));

    expect(state.selectedModelByAgent['agent-1']).toBeUndefined();
  });

  test('re-matches defaultSelectedModel for custom models', () => {
    let state = modelReducer(undefined, setDefaultSelectedModel(modelA));
    const updatedModelA: Model = { ...modelA, supportsImage: true };
    state = modelReducer(state, setAvailableModels([updatedModelA, modelB]));

    expect(state.defaultSelectedModel.supportsImage).toBe(true);
  });
});

// 1.0.4 专用版（SERVER_MODELS_SELECTABLE=false）：平台模型（isServerModel /
// lobsterai-server）一律不进 store，选择面只保留用户自配模型。下面这组用例
// 锁死这个口径：入口断供、旧 server 选择被清、自定义选择不被平台模型顶掉。
describe('1.0.4 专用版：平台模型不进 store', () => {
  test('setServerModels drops the entire server payload', () => {
    let state = modelReducer(undefined, setAvailableModels([modelA]));

    state = modelReducer(state, setServerModels([serverModel, serverKimiModel]));

    expect(state.availableModels).toEqual([modelA]);
  });

  test('setAvailableModels filters server models out of the payload', () => {
    const state = modelReducer(undefined, setAvailableModels([serverModel, modelB]));

    expect(state.availableModels).toEqual([modelB]);
  });
});

describe('setServerModels / clearServerModels', () => {
  test('setServerModels keeps a usable custom model selected when public server models are locked', () => {
    let state = modelReducer(undefined, setAvailableModels([modelA]));
    state = modelReducer(state, setDefaultSelectedModel(modelA));
    state = modelReducer(state, setServerModels([lockedServerModel]));

    // 用户自配模型可用时不被平台模型抢走选中；1.0.4 专用版下 locked server
    // 模型压根不进列表
    expect(state.defaultSelectedModel).toEqual(modelA);
    expect(state.availableModels).toEqual([modelA]);
  });

  test('setServerModels keeps the existing custom selection when no custom models exist', () => {
    let state = makeState({
      availableModels: [],
      defaultSelectedModel: modelA,
      selectedModelByAgent: {},
    });

    state = modelReducer(state, setServerModels([lockedServerModel]));

    // 1.0.4 专用版：locked server 模型不进 store，清单维持为空、选中不动
    expect(state.availableModels).toEqual([]);
    expect(state.defaultSelectedModel).toEqual(modelA);
  });

  test('setAvailableModels clears custom models without resurrecting server models', () => {
    let state = makeState({
      availableModels: [lockedServerModel, modelA],
      defaultSelectedModel: modelA,
      selectedModelByAgent: {},
    });

    state = modelReducer(state, setAvailableModels([]));

    // 1.0.4 专用版：server 模型不再被「保留」——清单直接清空
    expect(state.availableModels).toEqual([]);
    expect(state.defaultSelectedModel).toEqual(modelA);
  });

  test('setServerModels keeps a usable custom model default when per-agent selection resolves to a locked server model', () => {
    let state = makeState({
      availableModels: [lockedServerModel, modelA],
      defaultSelectedModel: modelA,
      selectedModelByAgent: { 'agent-1': lockedServerModel },
    });

    state = modelReducer(state, setServerModels([lockedServerModel]));

    expect(state.selectedModelByAgent['agent-1']).toBeUndefined();
    expect(state.defaultSelectedModel).toEqual(modelA);
  });

  test('setServerModels keeps per-agent custom selections intact', () => {
    let state = makeState({
      availableModels: [modelA],
      defaultSelectedModel: modelA,
      selectedModelByAgent: { 'agent-1': modelA },
    });

    state = modelReducer(state, setServerModels([serverModel]));

    // 1.0.4 专用版：server 清单刷新（payload 被丢）不打掉 per-agent 的自定义选择
    expect(state.selectedModelByAgent['agent-1']).toEqual(modelA);
  });

  test('setServerModels keeps a same-id custom model selection without the server twin', () => {
    let state = makeState({
      availableModels: [customKimiModel],
      defaultSelectedModel: customKimiModel,
      selectedModelByAgent: { 'agent-1': customKimiModel },
    });

    state = modelReducer(state, setServerModels([serverKimiModel]));

    // 1.0.4 专用版：同名服务端模型不进列表，用户自配模型独占选择面
    expect(state.availableModels).toEqual([customKimiModel]);
    expect(state.defaultSelectedModel).toEqual(customKimiModel);
    expect(state.selectedModelByAgent['agent-1']).toEqual(customKimiModel);
  });

  test('setAvailableModels keeps user-configured models in the selector', () => {
    // 1.0.4 特殊版本：设置里自配的模型必须能出现在模型下拉里
    const state = modelReducer(undefined, setAvailableModels([serverModel, customKimiModel]));

    expect(state.availableModels).toContainEqual(customKimiModel);
  });

  test('setAvailableModels re-points a same-id server selection to the custom twin', () => {
    let state = makeState({
      availableModels: [serverKimiModel],
      defaultSelectedModel: serverKimiModel,
      selectedModelByAgent: { 'agent-1': serverKimiModel },
    });

    state = modelReducer(state, setAvailableModels([customKimiModel]));

    // 1.0.4 专用版：server 身份的选中不再被保留——defaultSelectedModel 落到
    // 同名自定义模型上，per-agent 的 server 选择被清（身份不同即视为不可用）
    expect(state.defaultSelectedModel).toEqual(customKimiModel);
    expect(state.selectedModelByAgent['agent-1']).toBeUndefined();
  });

  test('clearServerModels removes server model entries from per-agent map', () => {
    let state = modelReducer(undefined, setSelectedModel({ agentId: 'agent-1', model: serverModel }));
    // Ensure there's at least one non-server model available
    state = modelReducer(state, setAvailableModels([modelA]));
    state = modelReducer(state, setServerModels([serverModel]));
    state = modelReducer(state, clearServerModels());

    // serverModel no longer available → per-agent entry removed
    expect(state.selectedModelByAgent['agent-1']).toBeUndefined();
  });
});

describe('selectAgentSelectedModel', () => {
  test('returns per-agent override when present', () => {
    const state = makeState({
      selectedModelByAgent: { 'agent-1': modelA },
      availableModels: [modelA, modelB],
      defaultSelectedModel: modelB,
    });

    const result = selectAgentSelectedModel(state, 'agent-1', '');
    expect(result).toEqual(modelA);
  });

  test('resolves from agent model ref when no override', () => {
    const state = makeState({
      selectedModelByAgent: {},
      availableModels: [modelA, modelB],
      defaultSelectedModel: modelB,
    });

    const result = selectAgentSelectedModel(state, 'agent-1', 'openai/gpt-4o');
    expect(result.id).toBe('gpt-4o');
  });

  test('uses explicit server agent model ref over a same-id custom override', () => {
    const state = makeState({
      selectedModelByAgent: { 'agent-1': customKimiModel },
      availableModels: [serverKimiModel, customKimiModel],
      defaultSelectedModel: customKimiModel,
    });

    const result = selectAgentSelectedModel(state, 'agent-1', 'lobsterai-server/kimi-k2.6');

    expect(result).toEqual(serverKimiModel);
  });

  test('uses explicit custom agent model ref over a same-id server override', () => {
    const state = makeState({
      selectedModelByAgent: { 'agent-1': serverKimiModel },
      availableModels: [serverKimiModel, customKimiModel],
      defaultSelectedModel: serverKimiModel,
    });

    const result = selectAgentSelectedModel(state, 'agent-1', 'moonshot/kimi-k2.6');

    expect(result).toEqual(customKimiModel);
  });

  test('ignores explicit agent model refs that resolve to locked server models', () => {
    const state = makeState({
      selectedModelByAgent: {},
      availableModels: [lockedServerModel, modelA],
      defaultSelectedModel: modelA,
    });

    const result = selectAgentSelectedModel(state, 'agent-1', 'lobsterai-server/server-model');

    expect(result).toEqual(modelA);
  });

  test('falls back to defaultSelectedModel when agent model is empty', () => {
    const state = makeState({
      selectedModelByAgent: {},
      availableModels: [modelA, modelB],
      defaultSelectedModel: modelB,
    });

    const result = selectAgentSelectedModel(state, 'agent-1', '');
    expect(result).toEqual(modelB);
  });

  test('falls back to defaultSelectedModel when agent model ref is invalid', () => {
    const state = makeState({
      selectedModelByAgent: {},
      availableModels: [modelA, modelB],
      defaultSelectedModel: modelB,
    });

    const result = selectAgentSelectedModel(state, 'agent-1', 'nonexistent/model');
    expect(result).toEqual(modelB);
  });
});
