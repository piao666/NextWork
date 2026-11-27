import { describe, expect, test } from 'vitest';

import { ApiFormat, ProviderName } from '../../shared/providers';
import { modelRequestThinking } from './requestPolicy';

describe('modelRequestThinking', () => {
  test('平台 deepseek-v4 系默认关思考', () => {
    expect(modelRequestThinking(ProviderName.LobsteraiServer, 'deepseek-v4.1-flash-1017', ApiFormat.OpenAI))
      .toEqual({ thinking: { type: 'disabled' } });
  });

  test('出图显式要求开思考时改发 enabled（widget 出图要先列坐标再核对）', () => {
    expect(modelRequestThinking(ProviderName.LobsteraiServer, 'deepseek-v4.1-flash-1017', ApiFormat.OpenAI, true))
      .toEqual({ thinking: { type: 'enabled' } });
    expect(modelRequestThinking(ProviderName.LobsteraiServer, 'deepseek-v4-pro-0813', ApiFormat.OpenAI, true))
      .toEqual({ thinking: { type: 'enabled' } });
  });

  test('非平台 deepseek-v4 模型不发 thinking 字段，无论是否要求开思考', () => {
    expect(modelRequestThinking(ProviderName.OpenAI, 'deepseek-v4.1-flash-1017', ApiFormat.OpenAI, true)).toEqual({});
    expect(modelRequestThinking(ProviderName.LobsteraiServer, 'qwen3.6-plus', ApiFormat.OpenAI, true)).toEqual({});
    expect(modelRequestThinking(ProviderName.LobsteraiServer, 'deepseek-v4-pro-0813', ApiFormat.Anthropic, true)).toEqual({});
  });

  test('开思考时可带思考档位 reasoning_effort（不给档位会吃满输出窗口）', () => {
    expect(modelRequestThinking(ProviderName.LobsteraiServer, 'deepseek-v4.1-flash-1017', ApiFormat.OpenAI, true, 'low'))
      .toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'low' });
    expect(modelRequestThinking(ProviderName.LobsteraiServer, 'deepseek-v4.1-flash-1017', ApiFormat.OpenAI, false, 'low'))
      .toEqual({ thinking: { type: 'disabled' } });
  });

  // 2026-11-26 诊断包 dff1fab5：qwen 关思考重试没发任何字段，实际照样思考 6255 token。
  test('平台 qwen3 系关思考时显式发 enable_thinking:false，开思考时不发字段', () => {
    expect(modelRequestThinking(ProviderName.LobsteraiServer, 'qwen3.6-plus', ApiFormat.OpenAI))
      .toEqual({ enable_thinking: false });
    expect(modelRequestThinking(ProviderName.LobsteraiServer, 'qwen3.6-plus', ApiFormat.OpenAI, false, 'low'))
      .toEqual({ enable_thinking: false });
    expect(modelRequestThinking(ProviderName.LobsteraiServer, 'qwen3.6-plus', ApiFormat.OpenAI, true, 'low')).toEqual({});
    expect(modelRequestThinking(ProviderName.OpenAI, 'qwen3.6-plus', ApiFormat.OpenAI)).toEqual({});
  });
});
