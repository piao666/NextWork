import { configureStore } from '@reduxjs/toolkit';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { expect, test } from 'vitest';

import kitReducer, { setActiveKitIds, setInstalledKits, setMarketplaceKits } from '../../store/slices/kitSlice';
import KitsPopover from './KitsPopover';

test.each([false, true])('kit selection matches skill selection without changing its content (active=%s)', (active) => {
  const store = configureStore({ reducer: { kit: kitReducer } });
  store.dispatch(setMarketplaceKits([{ id: 'kit', name: 'Test kit', description: 'Kit description' }]));
  store.dispatch(setInstalledKits({
    kit: { id: 'kit', version: '1', installedAt: 1, skills: null, mcpServers: [], connectors: [] },
  }));
  store.dispatch(setActiveKitIds(active ? ['kit'] : []));
  const html = renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(KitsPopover, {
      isOpen: true,
      asSubmenu: true,
      anchorRef: React.createRef<HTMLElement>(),
      onClose: () => undefined,
      onSelectKit: () => undefined,
      onManageKits: () => undefined,
    }),
  }));

  expect(html).toContain('Test kit');
  expect(html).toContain('Kit description');
  expect(html).toContain('mt-[3px] h-8 w-8');
  expect(html).toContain('space-y-0.5');
  expect(html.includes('bg-[rgba(41,74,251,0.1)] dark:bg-primary/15')).toBe(active);
  expect(html.includes('rounded bg-[#294AFB]')).toBe(active);
  if (active) {
    expect(html).toContain('h-3 w-3 text-white');
    expect(html).toContain('stroke-width="3"');
  } else {
    expect(html).toContain('hover:bg-surface-raised');
  }
});
