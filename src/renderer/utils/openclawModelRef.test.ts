import { OpenClawProviderId, ProviderName } from '@shared/providers/constants';
import { describe, expect, test } from 'vitest';

import { isCustomProviderModelRef, resolveOpenClawModelRef } from './openclawModelRef';

describe('resolveOpenClawModelRef', () => {
  test('resolves legacy OpenAI Codex refs to the canonical OpenAI provider', () => {
    const model = {
      id: 'gpt-5.4',
      name: 'GPT-5.4',
      providerKey: ProviderName.OpenAI,
      openClawProviderId: OpenClawProviderId.OpenAI,
    };

    expect(resolveOpenClawModelRef('openai-codex/gpt-5.4', [model])).toBe(model);
  });

  test('keeps compatibility with old OpenAI OAuth model lists', () => {
    const model = {
      id: 'gpt-5.4',
      name: 'GPT-5.4',
      providerKey: ProviderName.OpenAI,
      openClawProviderId: OpenClawProviderId.OpenAICodex,
    };

    expect(resolveOpenClawModelRef('openai/gpt-5.4', [model])).toBe(model);
  });
});

describe('isCustomProviderModelRef', () => {
  test('认得 custom_N 前缀的 ref（豁免失效判定的那类）', () => {
    expect(isCustomProviderModelRef('custom_0/maas-model')).toBe(true);
    expect(isCustomProviderModelRef('custom_12/my-model')).toBe(true);
  });

  test('服务端 / 内置 provider 的 ref 与裸 id 一律不豁免', () => {
    expect(isCustomProviderModelRef('lobsterai-server/kimi-k2.5')).toBe(false);
    expect(isCustomProviderModelRef('openai/gpt-5.4')).toBe(false);
    expect(isCustomProviderModelRef('maas-model')).toBe(false);
    expect(isCustomProviderModelRef('')).toBe(false);
  });
});
