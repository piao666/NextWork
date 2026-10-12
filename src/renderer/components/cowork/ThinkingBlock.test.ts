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

test.each([true, false])('keeps exactly one deep thinking header while streaming is %s', (isStreaming) => {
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
  expect(html).toContain('opacity-0 group-hover/thinking:opacity-100');
  expect(html).toContain('group-focus-visible/thinking:opacity-100');
  if (isStreaming) {
    expect(html).toContain('分析内容');
    expect(html).toContain('text-[15px] leading-relaxed text-[#868686]');
    expect(html).toContain('aria-expanded="true"');
  } else {
    expect(html).toContain(`${i18nService.t('coworkActivityThoughtProcess')}</span><svg`);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('opacity-0 group-hover/thinking:opacity-100');
    expect(html).toContain('group-focus-visible/thinking:opacity-100');
    expect(html).not.toContain('分析内容');
    expect(html).not.toContain('rotate-90');
  }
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
