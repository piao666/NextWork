import { OpenClawProviderId, ProviderName } from '@shared/providers/constants';
import { describe, expect, test } from 'vitest';

import { resolveOpenClawModelRef } from './openclawModelRef';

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

  // 2026-12-02 会话 cf85302b：服务端下发的 xjyh-ds-flash 与本地手选专用静态条目并存，
  // 消息 metadata 只存裸 id，解析返回 null，底部模型图标回落成通用立方体。
  test('resolves duplicate entries of the same server model to the one with an icon', () => {
    const manualOnly = {
      id: 'xjyh-ds-flash',
      name: 'xjyh-ds-flash',
      providerKey: ProviderName.LobsteraiServer,
      isServerModel: true,
    };
    const delivered = { ...manualOnly, iconUrl: 'https://example.com/icon.png' };
    const models = [manualOnly, delivered];

    expect(resolveOpenClawModelRef('xjyh-ds-flash', models)).toBe(delivered);
    expect(resolveOpenClawModelRef('lobsterai-server/xjyh-ds-flash', models)).toBe(delivered);
  });

  test('keeps a bare id shared across different providers ambiguous', () => {
    const models = [
      { id: 'shared', name: 'Server shared', providerKey: ProviderName.LobsteraiServer, isServerModel: true },
      { id: 'shared', name: 'User shared', providerKey: ProviderName.OpenAI, openClawProviderId: OpenClawProviderId.OpenAI },
    ];

    expect(resolveOpenClawModelRef('shared', models)).toBeNull();
  });
});
