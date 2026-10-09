import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import { i18nService } from '../../services/i18n';
import ThinkingBlock from './ThinkingBlock';

test.each([true, false])('shows the thinking header only after streaming ends (%s)', (isStreaming) => {
  const html = renderToStaticMarkup(React.createElement(ThinkingBlock, {
    message: {
      id: 'thinking-1',
      type: 'assistant',
      content: '分析内容',
      timestamp: 1,
      metadata: { isThinking: true, isStreaming },
    },
  }));

  if (isStreaming) {
    expect(html).toContain('分析内容');
    expect(html).not.toContain(i18nService.t('reasoning'));
    expect(html).not.toContain('icon-NW_icon_duihua_shendusikao');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<svg');
  } else {
    expect(html).toContain(`${i18nService.t('reasoning')}</span><svg`);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('opacity-0 group-hover/thinking:opacity-100');
    expect(html).toContain('group-focus-visible/thinking:opacity-100');
    expect(html).not.toContain('分析内容');
    expect(html).not.toContain('rotate-90');
  }
});

test('places the translation action beside the completed thinking heading', () => {
  const html = renderToStaticMarkup(React.createElement(ThinkingBlock, {
    message: {
      id: 'thinking-completed',
      type: 'assistant',
      content: 'Thinking content',
      timestamp: 1,
      metadata: { isThinking: true, isStreaming: false },
    },
    action: React.createElement('button', null, i18nService.t('thinkingTranslate')),
  }));

  expect(html).toContain('<div class="flex items-center gap-2"><button');
  expect(html).toContain(`</button><div class="ml-auto flex shrink-0 items-center"><button>${i18nService.t('thinkingTranslate')}</button></div></div>`);
});
