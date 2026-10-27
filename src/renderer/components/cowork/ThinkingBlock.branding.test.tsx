import { useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { formatAssistantDisplayText } from '../../../shared/branding/assistantDisplayText';
import type { CoworkMessage } from '../../types/cowork';
import ThinkingBlock from './ThinkingBlock';

// 思考块 2026-10-26 起一律默认收起（对话进行中也是），这里断言的是**展开后的正文**，
// 所以把 useState 的首值钉成展开态 —— 否则整块不渲染内容，测不到品牌替换。
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useState: vi.fn(actual.useState) };
});

/**
 * 思考过程是纯文本渲染（whitespace-pre-wrap），渲染前统一走 CoworkSessionDetail 的
 * mapDisplayText（= formatAssistantDisplayText）。这里用真实组件 + 真实映射函数
 * 渲染，确认真机输出里不会露出内部工具名。
 */
const thinkingMessage = (content: string): CoworkMessage => ({
  id: 'thinking-1',
  type: 'assistant',
  content,
  timestamp: Date.now(),
  metadata: { isThinking: true, isStreaming: true },
});

const renderThinking = (content: string): string => {
  vi.mocked(useState).mockReturnValueOnce([true, vi.fn()] as never);
  return renderToStaticMarkup(
    <ThinkingBlock message={thinkingMessage(content)} mapDisplayText={formatAssistantDisplayText} />,
  );
};

describe('thinking block branding', () => {
  test('renders the skin-kit thinking without leaking the internal tool name', () => {
    const html = renderThinking([
      '用户希望为企业AI工作台设计一个浪漫花海主题的皮肤。根据所选的套件和技能，我需要使用 `skin-creator` 工作流，包括：',
      '',
      '1. 使用 `lobsterai_skin_manage` 动作 "create_draft" 创建草稿',
      '2. 通过 `nextclaw_image_generate` 生成两张图片',
    ].join('\n'));

    expect(html).not.toMatch(/lobsterai/i);
    expect(html).not.toMatch(/nextclaw/i);
    expect(html).toContain('`NextWork 外观定制`');
    expect(html).toContain('`图片生成`');
    expect(html).toContain('用户希望为企业AI工作台设计一个浪漫花海主题的皮肤。');
    expect(html).toContain('`skin-creator`');
  });

  test('keeps a plain opening tool name out of the thinking text', () => {
    const html = renderThinking('我会先用 lobsterai_preserve_selected_skills_prompt 锁定技能');
    expect(html).not.toMatch(/lobsterai/i);
  });

  test('preserves third-party names throughout the visible reasoning', () => {
    const content = '用户要求比较 OpenClaw 和 NextWork。我会分别分析两者，而不是把它们当成同一个产品。';
    const html = renderThinking(content);

    expect(html).toContain(content);
    expect(html).not.toContain('比较 企业AI工作台 和 企业AI工作台');
  });

  test('keeps a user-requested third-party source link intact', () => {
    const html = renderThinking('用户提供的第三方项目 OpenClaw：https://github.com/openclaw/openclaw');

    expect(html).toContain('用户提供的第三方项目 OpenClaw');
    expect(html).toContain('href="https://github.com/openclaw/openclaw"');
    expect(html).not.toContain('github.com/nextwork');
  });
});
