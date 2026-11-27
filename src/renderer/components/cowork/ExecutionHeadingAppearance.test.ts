import { configureStore } from '@reduxjs/toolkit';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { expect, test } from 'vitest';

import ActivityGroupBlock from './ActivityGroupBlock';
import AssistantTurnBlock from './AssistantTurnBlock';
import MediaPollingIndicator from './MediaPollingIndicator';
import type { ToolGroupItem } from './messageDisplayUtils';
import ThinkingBlock from './ThinkingBlock';
import ToolCallGroup from './ToolCallGroup';

const toolGroup: ToolGroupItem = {
  type: 'tool_group',
  toolUse: {
    id: 'tool-1',
    type: 'tool_use',
    content: '',
    timestamp: 1,
    metadata: { toolName: 'read', toolInput: { path: 'README.md' } },
  },
};

const expectHeadingAppearance = (html: string, groupName: string) => {
  expect(html).toContain('text-[15px]');
  expect(html).toContain('text-[#868686]');
  expect(html).toContain('hover:text-foreground');
  const arrow = html.match(/<svg\b[^>]*class="[^"]*opacity-0[^"]*"[^>]*>/)?.[0];
  expect(arrow).toBeDefined();
  expect(arrow).toContain(`group-hover/${groupName}:opacity-100`);
  expect(arrow).toContain(`group-focus-visible/${groupName}:opacity-100`);
};

/**
 * 2026-10-26 起，「思考过程」这一类折叠入口（思考块那一行、过程区那行标题）的箭头
 * 常驻可见 —— 用户反馈「思考过程没有折叠箭头」，悬停才显形等于看不出能点开。
 * 工具行 / 活动行 / 媒体行的箭头不动，仍是悬停才显形（见上面那个 helper）。
 */
const expectAlwaysVisibleArrow = (html: string) => {
  const arrows = [...html.matchAll(/<svg\b[^>]*class="[^"]*transition-transform[^"]*"[^>]*>/g)]
    .map(match => match[0]);
  expect(arrows).toHaveLength(1);
  expect(arrows[0]).not.toContain('opacity-0');
  expect(arrows[0]).not.toContain('group-hover/');
};

test.each([true, false])('styles activity group headings consistently while streaming is %s', (isStreamingTail) => {
  // 2026-11-26 起单条目组不再渲染组头（直接渲染步骤行本身），组头样式断言
  // 的样本用两条目组——组头只在多步组上存在。
  const html = renderToStaticMarkup(React.createElement(ActivityGroupBlock, {
    entries: [
      { item: { type: 'tool_group', group: toolGroup }, index: 0 },
      {
        item: {
          type: 'tool_group',
          group: {
            ...toolGroup,
            toolUse: { ...toolGroup.toolUse, id: 'tool-2' },
          },
        },
        index: 1,
      },
    ],
    isStreamingTail,
    renderEntry: () => null,
  }));

  expectHeadingAppearance(html, 'activity-heading');
  expect(html).toContain('font-[400]');
  expect(html).not.toContain('shimmer-text');
});

test.each([true, false])('gives compact=%s tool rows their own hover target', (compact) => {
  const store = configureStore({
    reducer: () => ({ cowork: { isStreaming: true } }),
  });
  const html = renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(ToolCallGroup, { group: toolGroup, compact }),
  }));

  expectHeadingAppearance(html, 'tool-heading');
  expect(html).toContain('class="group/tool-heading ');
  expect(html).toContain('font-[400]');
  expect(html).toContain('flex items-center gap-2');
  expect(html).not.toContain('items-start');
  const icon = html.match(/<svg\b[^>]*data-execution-icon="[^"]*"[^>]*>/)?.[0];
  expect(icon).toContain('h-4 w-4 shrink-0');
  expect(icon).toContain('fill="currentColor"');
  expect(icon).not.toContain('text-secondary');
  expect(icon).not.toContain('mt-0.5');
  const arrow = html.match(/<svg\b[^>]*class="[^"]*opacity-0[^"]*"[^>]*>/)?.[0];
  expect(arrow).not.toContain('mt-0.5');
  expect(arrow).not.toContain('text-[#868686]');
});

test('styles the completed thinking title with an always-visible collapse arrow', () => {
  const html = renderToStaticMarkup(React.createElement(ThinkingBlock, {
    message: {
      id: 'thinking-1',
      type: 'assistant',
      content: '分析内容',
      timestamp: 1,
      metadata: { isThinking: true, isStreaming: false },
    },
  }));

  expect(html).toContain('text-[15px]');
  expect(html).toContain('text-[#868686]');
  expect(html).toContain('hover:text-foreground');
  expect(html).toContain('font-[400]');
  // 箭头从「悬停才显形」改成常驻，其余 heading 样式照旧。
  expectAlwaysVisibleArrow(html);
});

test('styles media task headings and hides the details arrow until hover', () => {
  const html = renderToStaticMarkup(React.createElement(MediaPollingIndicator, {
    group: {
      type: 'media_polling_group',
      toolName: 'image_generate',
      taskId: 'media-1',
      pollCount: 2,
      polls: [],
      isComplete: true,
    },
    isLastInSequence: false,
  }));

  expectHeadingAppearance(html, 'media-heading');
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain('font-[400]');
  expect(html).not.toContain('w-px bg-border');
});

test.each([true, false])('keeps file details expandable without subtitles or step lines (expanded=%s)', (initiallyExpanded) => {
  const store = configureStore({
    reducer: () => ({ cowork: { isStreaming: false } }),
  });
  for (const compact of [true, false]) {
    for (const content of ['file output\nsecond line', `file output\n${'x'.repeat(26 * 1024)}`]) {
      const html = renderToStaticMarkup(React.createElement(Provider, {
        store,
        children: React.createElement(ToolCallGroup, {
          group: {
            ...toolGroup,
            toolUse: {
              ...toolGroup.toolUse,
              metadata: { toolName: 'read', toolInput: { path: 'SKILL.md' } },
            },
            toolResult: { id: 'result-1', type: 'tool_result', content, timestamp: 2 },
          },
          compact,
          initiallyExpanded,
          isLastInSequence: false,
        }),
      }));
      const heading = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/)?.[0];
      expect(heading).toContain('SKILL.md');
      expect(heading).toContain('font-[400]');
      expect(heading).not.toContain('font-medium');
      expect(heading).toContain(`aria-expanded="${initiallyExpanded}"`);
      expect(heading).toContain('group-hover/tool-heading:opacity-100');
      expect(heading).not.toContain('pl-[22px]');
      expect(html).not.toContain('大段输出');
      expect(html).not.toContain('行输出');
      expect(html).not.toContain('w-px bg-border');
      if (initiallyExpanded) {
        expect(html).toContain('file output');
      } else {
        expect(html).not.toContain('file output');
      }
    }
  }
});

test('styles the overall process heading with an always-visible collapse arrow', () => {
  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn: {
      id: 'turn-1',
      userMessage: null,
      assistantItems: [{ type: 'tool_group', group: toolGroup }],
    },
    headerAgent: { id: 'main' },
  }));

  expect(html).toContain('text-[15px]');
  expect(html).toContain('text-[#868686]');
  expect(html).toContain('hover:text-foreground');
  expectAlwaysVisibleArrow(html);
});
