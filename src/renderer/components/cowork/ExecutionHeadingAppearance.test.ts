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
  const arrow = html.match(/<svg\b[^>]*class="[^"]*opacity-0[^"]*"[^>]*>/)?.[0];
  expect(arrow).toBeDefined();
  expect(arrow).toContain(`group-hover/${groupName}:opacity-100`);
  expect(arrow).toContain(`group-focus-visible/${groupName}:opacity-100`);
};

test.each([true, false])('styles activity group headings consistently while streaming is %s', (isStreamingTail) => {
  const html = renderToStaticMarkup(React.createElement(ActivityGroupBlock, {
    entries: [{ item: { type: 'tool_group', group: toolGroup }, index: 0 }],
    isStreamingTail,
    renderEntry: () => null,
  }));

  expectHeadingAppearance(html, 'activity-heading');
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
  expect(html).toContain('<span class="text-[15px] text-[#868686]">');
});

test('styles the completed thinking title without changing its hover-only arrow', () => {
  const html = renderToStaticMarkup(React.createElement(ThinkingBlock, {
    message: {
      id: 'thinking-1',
      type: 'assistant',
      content: '分析内容',
      timestamp: 1,
      metadata: { isThinking: true, isStreaming: false },
    },
  }));

  expectHeadingAppearance(html, 'thinking');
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
  }));

  expectHeadingAppearance(html, 'media-heading');
  expect(html).toContain('aria-expanded="false"');
});

test('styles the overall process heading and hides its arrow until hover', () => {
  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn: {
      id: 'turn-1',
      userMessage: null,
      assistantItems: [{ type: 'tool_group', group: toolGroup }],
    },
    headerAgent: { id: 'main' },
  }));

  expectHeadingAppearance(html, 'process-heading');
});
