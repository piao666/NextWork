import { expect, test } from 'vitest';

import {
  countVisibleModelSelectorRows,
  isModelAgenticBlocked,
  partitionModelSelectorModels,
  resolveDropdownListMaxHeight,
  resolveHoverCardTop,
  shouldRenderSelectedModelUnavailableFallback,
} from './ModelSelector';

test('keeps a logged-in stale server model visible only while the model list is empty', () => {
  const selectedModel = {
    id: 'deepseek-v4-flash',
    name: 'DeepSeek V4 Flash',
    isServerModel: true,
  };

  expect(shouldRenderSelectedModelUnavailableFallback(0, selectedModel, true)).toBe(true);
  expect(shouldRenderSelectedModelUnavailableFallback(1, selectedModel, true)).toBe(false);
  expect(shouldRenderSelectedModelUnavailableFallback(0, selectedModel, false)).toBe(false);
  expect(shouldRenderSelectedModelUnavailableFallback(0, {
    id: 'deepseek-v4-flash',
    name: 'DeepSeek V4 Flash',
  }, true)).toBe(false);
  expect(shouldRenderSelectedModelUnavailableFallback(0, null, true)).toBe(false);
});

test('keeps primary and more-model order stable while moving the folded group last', () => {
  const primaryFirst = { id: 'primary-1', name: 'Primary 1' };
  const moreFirst = { id: 'more-1', name: 'More 1', moreModel: true };
  const primarySecond = { id: 'primary-2', name: 'Primary 2' };
  const moreSecond = { id: 'more-2', name: 'More 2', moreModel: true };

  expect(partitionModelSelectorModels([
    primaryFirst,
    moreFirst,
    primarySecond,
    moreSecond,
  ])).toEqual({
    primaryModels: [primaryFirst, primarySecond],
    moreModels: [moreFirst, moreSecond],
  });
});

test('counts a collapsed more-model section as one row until expanded', () => {
  const models = [
    { id: 'primary', name: 'Primary' },
    { id: 'more-1', name: 'More 1', moreModel: true },
    { id: 'more-2', name: 'More 2', moreModel: true },
  ];

  expect(countVisibleModelSelectorRows(models, false)).toBe(2);
  expect(countVisibleModelSelectorRows(models, true)).toBe(4);
});

test('keeps model hover card above the viewport bottom', () => {
  expect(resolveHoverCardTop(790, 260, 900)).toBe(632);
});

test('keeps model hover card below the viewport top margin', () => {
  expect(resolveHoverCardTop(-20, 120, 900)).toBe(8);
});

test('does not move a fully visible model hover card', () => {
  expect(resolveHoverCardTop(240, 180, 900)).toBe(240);
});

test('pins model hover card to the margin when it is taller than the viewport', () => {
  expect(resolveHoverCardTop(160, 1000, 900)).toBe(8);
});

test('caps the model list at its default height when space allows', () => {
  expect(resolveDropdownListMaxHeight(600, true, true)).toBe(288);
});

test('shrinks the model list so group tabs and footer stay visible in short windows', () => {
  // 341px available minus tabs (49) + footer (33) + borders (2)
  expect(resolveDropdownListMaxHeight(341, true, true)).toBe(257);
});

test('keeps at least three model rows visible when space is extremely tight', () => {
  expect(resolveDropdownListMaxHeight(50, true, true)).toBe(104);
});

test('uses the full available space when tabs and footer are hidden', () => {
  expect(resolveDropdownListMaxHeight(200, false, false)).toBe(198);
});

test('blocks only explicitly unready server models from agent selection', () => {
  expect(isModelAgenticBlocked({
    isServerModel: true,
    runtimeProfile: 'moonshot-kimi-k3',
    agenticReady: false,
  })).toBe(true);
  expect(isModelAgenticBlocked({
    isServerModel: true,
    runtimeProfile: 'moonshot-kimi-k3',
  })).toBe(true);
  expect(isModelAgenticBlocked({
    isServerModel: true,
    runtimeProfile: 'moonshot-kimi-k3',
    agenticReady: true,
  })).toBe(false);
  expect(isModelAgenticBlocked({
    isServerModel: true,
    agenticReady: false,
  })).toBe(false);
  expect(isModelAgenticBlocked({
    isServerModel: false,
    runtimeProfile: 'moonshot-kimi-k3',
    agenticReady: false,
  })).toBe(false);
});
