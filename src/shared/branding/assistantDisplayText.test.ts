import { describe, expect, test } from 'vitest';

import { formatAssistantDisplayText } from './assistantDisplayText';

describe('formatAssistantDisplayText', () => {
  test.each([
    '介绍 OpenClaw 的架构',
    '比较 OpenClaw 和 NextWork，不要混淆这两个项目。',
    'OpenClaw、LobsterAI 与 NextWork 是本次讨论的对象。',
    'https://github.com/openclaw/openclaw',
    '/Users/example/AppData/Roaming/NextWorkDev/openclaw-8.1/state/workspace-main',
    'D:\\NextWorkDev\\openclaw-8.1\\state\\workspace-main',
    '`openclaw`、`OPENCLAW_STATE_DIR` 和 `NextWork`',
    '```sh\nopenclaw --version\n```',
  ])('preserves third-party names and executable references: %s', (content) => {
    expect(formatAssistantDisplayText(content)).toBe(content);
  });

  test('preserves every streaming prefix of a third-party comparison', () => {
    const content = '比较 OpenClaw 和 NextWork：https://github.com/openclaw/openclaw';
    for (let length = 0; length <= content.length; length += 1) {
      const prefix = content.slice(0, length);
      expect(formatAssistantDisplayText(prefix)).toBe(prefix);
    }
  });

  test('retains existing display aliases for registered internal tools', () => {
    expect(formatAssistantDisplayText('使用 `lobsterai_skin_manage` 和 nextclaw_image_generate'))
      .toBe('使用 `NextWork 外观定制` 和 图片生成');
  });

  test('retains product feature names and their existing repair rule', () => {
    expect(formatAssistantDisplayText('NextWork 外观定制')).toBe('NextWork 外观定制');
    expect(formatAssistantDisplayText('企业AI工作台 外观定制')).toBe('NextWork 外观定制');
  });

  test.each([undefined, null, ''])('accepts empty text: %s', (content) => {
    expect(formatAssistantDisplayText(content)).toBe('');
  });

  // 展示层兜底：修复上线前已落库的旧脏值在渲染时自愈
  // （2026-11-04 客户机 c8ab49c5，glm-5.3 泄出 RL 停止标记）。
  test('strips a leaked stop-marker tail from persisted text', () => {
    expect(formatAssistantDisplayText('三天计划已列出。\n\n<PUNISH_STOP>'))
      .toBe('三天计划已列出。');
  });

  test('keeps an inline-code stop marker that the text is discussing', () => {
    const content = '触发词是 `<PUNISH_STOP>`，别当成正文';
    expect(formatAssistantDisplayText(content)).toBe(content);
  });
});
