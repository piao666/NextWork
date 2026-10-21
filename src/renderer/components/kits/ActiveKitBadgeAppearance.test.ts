import { configureStore } from '@reduxjs/toolkit';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { expect, test } from 'vitest';

import ActiveKitBadge from './ActiveKitBadge';

test('kit badges use the blue inline treatment and the requested hover-replaceable icon', () => {
  const store = configureStore({ reducer: () => ({ kit: {
    activeKitIds: ['engineering'],
    marketplaceKits: [{ id: 'engineering', name: 'Engineering' }],
  } }) });
  const html = renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(ActiveKitBadge),
  }));

  expect(html).toContain('Engineering');
  expect(html).toContain('bg-[rgba(22,119,255,0.15)]');
  expect(html).toContain('text-[#006AFF]');
  expect(html).toContain('icon-NW_icon_zhuanjiataojian');
  expect(html).toContain('group-hover:opacity-0');
  expect(html).toContain('group-hover:opacity-100');
  expect(html).not.toContain('bg-primary-muted');
});
