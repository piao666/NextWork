import React, { useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import ThinkingBlock from './ThinkingBlock';

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useState: vi.fn(actual.useState) };
});

test('hides streaming content when collapsed and shows the latest text when reopened', () => {
  const stateSpy = vi.mocked(useState);
  try {
    for (const isExpanded of [false, true]) {
      stateSpy.mockReturnValueOnce([isExpanded, vi.fn()]);
      const html = renderToStaticMarkup(React.createElement(ThinkingBlock, {
        message: {
          id: 'streaming-thinking',
          type: 'assistant',
          content: '最新思考内容',
          timestamp: 1,
          metadata: { isThinking: true, isStreaming: true },
        },
      }));
      expect(html).toContain(`aria-expanded="${isExpanded}"`);
      if (isExpanded) {
        expect(html).toContain('最新思考内容');
      } else {
        expect(html).not.toContain('最新思考内容');
        expect(html).not.toContain('rotate-90');
      }
    }
  } finally {
    stateSpy.mockRestore();
  }
});

// 2026-10-26 用户口径：思考过程在**对话进行中也要折叠** —— 流式与否都默认收起，
// 只留一行「深度思考」；折叠箭头常驻可见（原先流式恒展开、箭头 hover 才显形）。
test.each([true, false])('keeps the deep thinking row collapsed with a visible chevron while streaming is %s', (isStreaming) => {
  const html = renderToStaticMarkup(React.createElement(ThinkingBlock, {
    message: {
      id: 'thinking-1',
      type: 'assistant',
      content: '分析内容',
      timestamp: 1,
      metadata: { isThinking: true, isStreaming },
    },
  }));

  expect(html.split(i18nService.t('coworkActivityThoughtProcess'))).toHaveLength(2);
  expect(html).not.toContain(i18nService.t('reasoning'));
  // 箭头常驻：不再有 opacity-0 / group-hover 那套「悬停才显形」。
  expect(html).toContain('h-3 w-3 flex-shrink-0 transition-transform duration-200');
  expect(html).not.toContain('opacity-0');
  expect(html).toContain(`${i18nService.t('coworkActivityThoughtProcess')}</span><svg`);
  expect(html).toContain('aria-expanded="false"');
  expect(html).not.toContain('rotate-90');
  expect(html).not.toContain('分析内容');
});

test.each([true, false])('places translation beside the thinking heading while streaming is %s', (isStreaming) => {
  const html = renderToStaticMarkup(React.createElement(ThinkingBlock, {
    message: {
      id: 'thinking-completed',
      type: 'assistant',
      content: 'Thinking content',
      timestamp: 1,
      metadata: { isThinking: true, isStreaming },
    },
    action: React.createElement('button', null, i18nService.t('thinkingTranslate')),
  }));

  expect(html).toContain('<div class="flex items-center gap-2"><button');
  expect(html).toContain(`</button><div class="ml-auto flex shrink-0 items-center"><button>${i18nService.t('thinkingTranslate')}</button></div></div>`);
});


test.each([false, true])('expanded thinking has a 200px scroll limit (streaming=%s)', (isStreaming) => {
  vi.mocked(useState).mockReturnValueOnce([true, vi.fn()]);
  const html = renderToStaticMarkup(React.createElement(ThinkingBlock, {
    message: { id: 'height-limit', type: 'assistant', content: 'Thinking content', timestamp: 1,
      metadata: { isThinking: true, isStreaming } },
  }));
  expect(html).toContain('max-h-[200px] overflow-y-auto');
  expect(html).toContain('border-l-4 border-border py-2 pl-4 pr-3');
  expect(html).not.toContain('pl-4 pr-3 pb-2');
  expect(html).toContain('Thinking content');
});
