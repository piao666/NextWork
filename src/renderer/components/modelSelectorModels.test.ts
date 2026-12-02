import { ProviderName } from '@shared/providers';
import { describe, expect, test } from 'vitest';

import type { Model } from '../store/slices/modelSlice';
import { getModelSelectorModels, MANUAL_ONLY_MODELS, mergeManualOnlyModels } from './modelSelectorModels';

const server = (id: string, group: string, sortOrder = 0, extra: Partial<Model> = {}): Model => ({
  id,
  name: id,
  group,
  sortOrder,
  modelType: 1,
  isServerModel: true,
  providerKey: ProviderName.LobsteraiServer,
  ...extra,
});

describe('getModelSelectorModels', () => {
  test('keeps the home selector category and per-category order regardless of WSS arrival order', () => {
    const models = [
      server('fast', '1'),
      server('top-later', '3', 20),
      server('main', '2'),
      server('top-first', '3', 10),
    ];
    const result = getModelSelectorModels(models);

    expect(result.orderedModels.map(model => model.id)).toEqual(['top-first', 'top-later', 'main', 'fast']);
    expect(result.serverModelsByCategory['顶级模型'].map(model => model.id)).toEqual(['top-first', 'top-later']);
    expect(models.map(model => model.id)).toEqual(['fast', 'top-later', 'main', 'top-first']);
  });

  test('hides server image and hidden models while retaining accessible and restricted user models', () => {
    const userModels: Model[] = [
      { id: 'restricted', name: 'Restricted', accessible: false },
      { id: 'available', name: 'Available' },
    ];
    const models = [
      server('hidden', '3', 0, { hideInUI: true }),
      server('image', '3', 0, { modelType: 2 }),
      server('shown', '2'),
      ...userModels,
    ];

    expect(getModelSelectorModels(models).orderedModels.map(model => model.id)).toEqual([
      'shown', 'available', 'restricted',
    ]);
  });

  test('preserves separate entries for models sharing an id across providers', () => {
    const models: Model[] = [
      server('shared', '3'),
      { id: 'shared', name: 'User shared', providerKey: ProviderName.OpenAI },
    ];

    expect(getModelSelectorModels(models).orderedModels).toEqual(models);
  });

  // 2026-12-02 会话 cf85302b：服务端开始下发 xjyh-ds-flash 后，静态手选条目不能再重复一份。
  test('does not duplicate manual-only models the server already delivers', () => {
    const delivered = server('xjyh-ds-flash', '1', 0, { iconUrl: 'https://example.com/icon.png' });
    const merged = mergeManualOnlyModels([delivered]);

    expect(merged.filter(model => model.id === 'xjyh-ds-flash')).toEqual([delivered]);
    expect(getModelSelectorModels(merged).manualOnlyModels).toEqual([]);
  });

  test('still appends manual-only models the server does not deliver', () => {
    const merged = mergeManualOnlyModels([server('fast', '1')]);

    expect(merged.map(model => model.id)).toEqual(['fast', ...MANUAL_ONLY_MODELS.map(model => model.id)]);
    expect(getModelSelectorModels(merged).manualOnlyModels).toEqual(MANUAL_ONLY_MODELS);
  });
});
