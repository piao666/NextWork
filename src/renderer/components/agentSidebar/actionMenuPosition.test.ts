import { expect, test } from 'vitest';

import { getActionMenuPosition } from './actionMenuPosition';

test('anchors task and agent actions outside the sidebar', () => {
  expect(getActionMenuPosition({ top: 200, right: 240 }, 260, { width: 1280, height: 800 }, 198))
    .toEqual({ left: 268, top: 200 });
});

test('keeps menus inside the viewport near the lower right edge', () => {
  expect(getActionMenuPosition({ top: 590, right: 490 }, 510, { width: 540, height: 600 }, 198))
    .toEqual({ left: 392, top: 394 });
});

test('keeps a visible menu when its anchor scrolls above the viewport', () => {
  expect(getActionMenuPosition({ top: -20, right: 240 }, 260, { width: 1280, height: 800 }, 130).top).toBe(8);
});
