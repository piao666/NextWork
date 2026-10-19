import { describe, expect, test } from 'vitest';

import type { Model } from '../../store/slices/modelSlice';
import {
  isModelRefResolvable,
  resolveAgentModelSelection,
  resolveAutoBaselineModel,
  resolveEffectiveModel,
} from './agentModelSelection';

const models: Model[] = [
  { id: 'gpt-4o', name: 'GPT-4o', providerKey: 'openai' },
  { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', providerKey: 'anthropic' },
  { id: 'deepseek-v3.2', name: 'DeepSeek', providerKey: 'anthropic' },
  { id: 'deepseek-v3.2', name: 'DeepSeek Server', providerKey: 'openai', isServerModel: true },
  { id: 'kimi-k2.6', name: 'Kimi K2.6', providerKey: 'moonshot' },
  { id: 'kimi-k2.6', name: 'Kimi K2.6 Server', providerKey: 'lobsterai-server', isServerModel: true },
];

const visionModel: Model = { id: 'qwen3.5-plus', name: 'Qwen3.5 Plus', providerKey: 'qwen', supportsImage: true };
const nonVisionModel: Model = { id: 'glm-5.1', name: 'GLM 5.1', providerKey: 'zhipu', supportsImage: false };

describe('resolveAgentModelSelection', () => {
  test('uses explicit agent model when present', () => {
    const result = resolveAgentModelSelection({
      agentModel: 'anthropic/claude-sonnet-4',
      availableModels: models,
      fallbackModel: models[0],
      engine: 'openclaw',
    });

    expect(result.selectedModel?.id).toBe('claude-sonnet-4');
    expect(result.usesFallback).toBe(false);
    expect(result.hasInvalidExplicitModel).toBe(false);
  });

  test('prefers explicit session model override over agent model', () => {
    const result = resolveAgentModelSelection({
      sessionModel: 'openai/gpt-4o',
      agentModel: 'anthropic/claude-sonnet-4',
      availableModels: models,
      fallbackModel: models[0],
      engine: 'openclaw',
    });

    expect(result.selectedModel?.id).toBe('gpt-4o');
    expect(result.usesFallback).toBe(false);
    expect(result.hasInvalidExplicitModel).toBe(false);
  });

  test('resolves same-id server session model to the server model', () => {
    const result = resolveAgentModelSelection({
      sessionModel: 'lobsterai-server/kimi-k2.6',
      agentModel: 'moonshot/kimi-k2.6',
      availableModels: models,
      fallbackModel: models[0],
      engine: 'openclaw',
    });

    expect(result.selectedModel?.providerKey).toBe('lobsterai-server');
    expect(result.selectedModel?.isServerModel).toBe(true);
    expect(result.usesFallback).toBe(false);
    expect(result.hasInvalidExplicitModel).toBe(false);
  });

  test('resolves same-id server agent model to the server model', () => {
    const result = resolveAgentModelSelection({
      agentModel: 'lobsterai-server/kimi-k2.6',
      availableModels: models,
      fallbackModel: models[0],
      engine: 'openclaw',
    });

    expect(result.selectedModel?.providerKey).toBe('lobsterai-server');
    expect(result.selectedModel?.isServerModel).toBe(true);
    expect(result.usesFallback).toBe(false);
    expect(result.hasInvalidExplicitModel).toBe(false);
  });

  test('falls back to the global model in openclaw when agent model is empty', () => {
    const result = resolveAgentModelSelection({
      agentModel: '',
      availableModels: models,
      fallbackModel: models[0],
      engine: 'openclaw',
    });

    expect(result.selectedModel?.id).toBe('gpt-4o');
    expect(result.usesFallback).toBe(true);
    expect(result.hasInvalidExplicitModel).toBe(false);
  });

  test('preserves explicit model resolution for the only supported engine', () => {
    const result = resolveAgentModelSelection({
      agentModel: 'anthropic/claude-sonnet-4',
      availableModels: models,
      fallbackModel: models[0],
      engine: 'openclaw',
    });

    expect(result.selectedModel?.id).toBe('claude-sonnet-4');
    expect(result.usesFallback).toBe(false);
    expect(result.hasInvalidExplicitModel).toBe(false);
  });

  test('silently falls back when agent model is invalid (not a session-level choice)', () => {
    const result = resolveAgentModelSelection({
      agentModel: 'deleted-model',
      availableModels: models,
      fallbackModel: models[0],
      engine: 'openclaw',
    });

    expect(result.selectedModel?.id).toBe('gpt-4o');
    expect(result.usesFallback).toBe(true);
    expect(result.hasInvalidExplicitModel).toBe(false);
  });

  test('silently falls back when agent model is an ambiguous bare id', () => {
    const result = resolveAgentModelSelection({
      agentModel: 'deepseek-v3.2',
      availableModels: models,
      fallbackModel: models[0],
      engine: 'openclaw',
    });

    expect(result.selectedModel?.id).toBe('gpt-4o');
    expect(result.usesFallback).toBe(true);
    expect(result.hasInvalidExplicitModel).toBe(false);
  });

  test('marks invalid session model override as error', () => {
    const result = resolveAgentModelSelection({
      sessionModel: 'deleted-provider/deleted-model',
      agentModel: 'anthropic/claude-sonnet-4',
      availableModels: models,
      fallbackModel: models[0],
      engine: 'openclaw',
    });

    expect(result.selectedModel?.id).toBe('gpt-4o');
    expect(result.usesFallback).toBe(true);
    expect(result.hasInvalidExplicitModel).toBe(true);
  });
});

describe('resolveEffectiveModel', () => {
  test('home page (no sessionId) uses globalSelectedModel even when agent model differs', () => {
    // Bug scenario: agent default model supports images, user picked a non-vision model in header
    const result = resolveEffectiveModel({
      sessionId: undefined,
      agentSelectedModel: visionModel,
      globalSelectedModel: nonVisionModel,
    });

    expect(result?.id).toBe('glm-5.1');
    expect(result?.supportsImage).toBe(false);
  });

  test('home page uses globalSelectedModel supportsImage=true when user picks vision model', () => {
    const result = resolveEffectiveModel({
      sessionId: undefined,
      agentSelectedModel: nonVisionModel,
      globalSelectedModel: visionModel,
    });

    expect(result?.id).toBe('qwen3.5-plus');
    expect(result?.supportsImage).toBe(true);
  });

  test('inside session (has sessionId) uses agentSelectedModel from session override', () => {
    const result = resolveEffectiveModel({
      sessionId: 'session-123',
      agentSelectedModel: nonVisionModel,
      globalSelectedModel: visionModel,
    });

    expect(result?.id).toBe('glm-5.1');
    expect(result?.supportsImage).toBe(false);
  });
});

describe('resolveAutoBaselineModel', () => {
  const serverModel = (id: string, extra: Partial<Model> = {}): Model => ({
    id,
    name: id,
    providerKey: 'lobsterai-server',
    isServerModel: true,
    ...extra,
  });

  test('prefers the server-side default model when the flag is present', () => {
    const result = resolveAutoBaselineModel([
      serverModel('deepseek-v4-flash-0731'),
      serverModel('qwen3.5-flash', { isDefault: true }),
    ]);

    expect(result?.id).toBe('qwen3.5-flash');
  });

  test('falls back to the first usable server model when nothing is flagged default', () => {
    // 0921 现场：上游下架默认档（qwen3.6-flash）时把 isDefaultText 标记一起带走，
    // 27 个模型的 isDefault 全是 false。此前这里返回 null，auto 既换不掉失效的
    // 旧模型也没得回落，用户看到"模型不可用 + auto 关着点不开"。
    const result = resolveAutoBaselineModel([
      serverModel('deepseek-v4-flash-0731'),
      serverModel('qwen3.5-flash'),
    ]);

    expect(result?.id).toBe('deepseek-v4-flash-0731');
  });

  test('skips inaccessible models and image models', () => {
    const result = resolveAutoBaselineModel([
      serverModel('blocked-model', { accessible: false }),
      serverModel('wan2.7-image', { modelType: 2 }),
      serverModel('deepseek-v4-flash-0731'),
    ]);

    expect(result?.id).toBe('deepseek-v4-flash-0731');
  });

  test('falls back to a local model when no server model is usable', () => {
    const result = resolveAutoBaselineModel([
      serverModel('blocked-model', { accessible: false }),
      { id: 'glm-5.1', name: 'GLM 5.1', providerKey: 'zhipu' },
    ]);

    expect(result?.id).toBe('glm-5.1');
  });

  test('returns null when nothing is usable', () => {
    expect(resolveAutoBaselineModel([])).toBeNull();
    expect(resolveAutoBaselineModel([serverModel('blocked', { accessible: false })])).toBeNull();
  });
});

describe('isModelRefResolvable', () => {
  test('is false for a delisted model and true for a listed one', () => {
    expect(isModelRefResolvable('lobsterai-server/qwen3.6-flash', models)).toBe(false);
    expect(isModelRefResolvable('anthropic/claude-sonnet-4', models)).toBe(true);
    expect(isModelRefResolvable('', models)).toBe(false);
  });
});
