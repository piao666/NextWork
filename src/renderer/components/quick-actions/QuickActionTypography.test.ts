import { configureStore } from '@reduxjs/toolkit';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { describe, expect, test } from 'vitest';

import quickActionReducer, { selectPrompt } from '../../store/slices/quickActionSlice';
import type { LocalizedQuickAction } from '../../types/quickAction';
import PromptPanel from './PromptPanel';
import QuickActionBar from './QuickActionBar';

const action: LocalizedQuickAction = {
  id: 'writing',
  label: 'Write a document',
  icon: '',
  color: '',
  skillMapping: '',
  prompts: [{ id: 'summary', label: 'Summary', description: 'Document summary', prompt: 'Summarize the document' }],
};

describe('quick action typography', () => {
  test.each([false, true])('keeps category text normal when selected=%s', (isSelected) => {
    const html = renderToStaticMarkup(React.createElement(QuickActionBar, {
      actions: [action],
      selectedActionId: isSelected ? action.id : null,
      onActionSelect: () => undefined,
    }));

    expect(html).toContain('font-[400]');
    expect(html).not.toContain('font-normal');
    expect(html).not.toMatch(/font-(medium|semibold|bold)/);
  });

  test.each([false, true])('emphasizes prompt titles but not descriptions when selected=%s', (isSelected) => {
    const store = configureStore({ reducer: { quickAction: quickActionReducer } });
    if (isSelected) store.dispatch(selectPrompt(action.prompts[0].id));
    const html = renderToStaticMarkup(React.createElement(Provider, {
      store,
      children: React.createElement(PromptPanel, {
        action,
        onPromptSelect: () => undefined,
      }),
    }));

    expect(html).toContain('text-sm font-[600] text-foreground');
    expect(html).toContain('text-[13px] font-[400] text-[#868686] dark:text-secondary');
    expect(html).not.toContain('font-normal');
    expect(html).not.toMatch(/font-(medium|semibold|bold)/);
  });
});
