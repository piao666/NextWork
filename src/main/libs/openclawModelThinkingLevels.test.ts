import { afterEach, describe, expect, test } from 'vitest';

import {
  clearServerModelMetadata,
  updateServerModelMetadata,
} from './claudeSettings';
import {
  resolveOpenClawThinkingLevelForModel,
  resolveSessionDefaultThinkingLevel,
} from './openclawModelThinkingLevels';

describe('resolveOpenClawThinkingLevelForModel', () => {
  afterEach(() => {
    clearServerModelMetadata();
  });

  test('maps a server product level to its configured OpenClaw carrier', () => {
    updateServerModelMetadata([{
      modelId: 'deepseek-v4-flash',
      supportsThinking: true,
      thinkingConfig: {
        options: [
          { level: 'off', openclawLevel: 'off' },
          { level: 'high', openclawLevel: 'high' },
          { level: 'max', openclawLevel: 'xhigh' },
        ],
        defaultLevel: 'high',
      },
    }]);

    expect(resolveOpenClawThinkingLevelForModel(
      'lobsterai-server/deepseek-v4-flash',
      'max',
    )).toBe('xhigh');
  });

  test('does not rewrite other providers or unconfigured levels', () => {
    expect(resolveOpenClawThinkingLevelForModel('openai/gpt-5', 'max')).toBe('max');
    expect(resolveOpenClawThinkingLevelForModel(
      'lobsterai-server/deepseek-v4-flash',
      'high',
    )).toBe('high');
  });

  test('falls back to the latest server default when a persisted level is removed', () => {
    updateServerModelMetadata([{
      modelId: 'deepseek-v4-flash',
      supportsThinking: true,
      thinkingConfig: {
        options: [
          { level: 'off', openclawLevel: 'off' },
          { level: 'high', openclawLevel: 'high' },
        ],
        defaultLevel: 'high',
      },
    }]);

    expect(resolveOpenClawThinkingLevelForModel(
      'lobsterai-server/deepseek-v4-flash',
      'max',
    )).toBe('high');
  });
});

describe('resolveSessionDefaultThinkingLevel', () => {
  const savedEnv = process.env.COWORK_DEFAULT_THINKING_LEVEL;
  afterEach(() => {
    if (savedEnv === undefined) delete process.env.COWORK_DEFAULT_THINKING_LEVEL;
    else process.env.COWORK_DEFAULT_THINKING_LEVEL = savedEnv;
  });

  test('defaults deepseek-v4 sessions to low so reasoning cannot starve tool calls', () => {
    expect(resolveSessionDefaultThinkingLevel('lobsterai-server/deepseek-v4-pro'))
      .toBe('low');
    expect(resolveSessionDefaultThinkingLevel('lobsterai-server/deepseek-v4-flash-0731'))
      .toBe('low');
  });

  test('leaves non-deepseek models without a default level', () => {
    expect(resolveSessionDefaultThinkingLevel('lobsterai-server/qwen3.6-plus-YoudaoInner'))
      .toBeUndefined();
  });

  test('lets COWORK_DEFAULT_THINKING_LEVEL override the fallback', () => {
    process.env.COWORK_DEFAULT_THINKING_LEVEL = 'medium';
    try {
      expect(resolveSessionDefaultThinkingLevel('lobsterai-server/deepseek-v4-pro'))
        .toBe('medium');
    } finally {
      delete process.env.COWORK_DEFAULT_THINKING_LEVEL;
    }
  });
});
