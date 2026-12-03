import { describe, expect, test } from 'vitest';

import { isPointerOnScrollbar, type ScrollableBox } from './markdownScrollbarHit';

interface Size { width: number; height: number }

/** A box at the origin with a 1px border: `client` excludes border and scrollbar, `scroll` is the content size. */
function box(outer: Size, client: Size, scroll: Size, parentElement: ScrollableBox | null = null): ScrollableBox {
  return {
    parentElement,
    clientWidth: client.width,
    clientHeight: client.height,
    clientLeft: 1,
    clientTop: 1,
    scrollWidth: scroll.width,
    scrollHeight: scroll.height,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: outer.width, bottom: outer.height }),
  };
}

const at = (clientX: number, clientY: number) => ({ clientX, clientY });

/** A 400×200 block holding a table wrapper that overflows horizontally with a 10px scrollbar. */
function wideTable() {
  const block = box({ width: 400, height: 200 }, { width: 400, height: 200 }, { width: 400, height: 200 });
  const wrapper = box({ width: 400, height: 200 }, { width: 398, height: 188 }, { width: 900, height: 188 }, block);
  const cell = box({ width: 100, height: 40 }, { width: 100, height: 40 }, { width: 100, height: 40 }, wrapper);
  return { block, wrapper, cell };
}

describe('isPointerOnScrollbar', () => {
  test('a press on the horizontal scrollbar of a wide table is a scrollbar hit', () => {
    const { block, wrapper } = wideTable();
    expect(isPointerOnScrollbar(wrapper, block, at(100, 195))).toBe(true);
  });

  test('a press inside the table content is not a scrollbar hit', () => {
    const { block, wrapper, cell } = wideTable();
    expect(isPointerOnScrollbar(cell, block, at(50, 20))).toBe(false);
    expect(isPointerOnScrollbar(wrapper, block, at(100, 150))).toBe(false);
  });

  test('a table that fits has no scrollbar to hit', () => {
    const block = box({ width: 400, height: 200 }, { width: 400, height: 200 }, { width: 400, height: 200 });
    const wrapper = box({ width: 400, height: 200 }, { width: 398, height: 198 }, { width: 398, height: 198 }, block);
    expect(isPointerOnScrollbar(wrapper, block, at(100, 199.5))).toBe(false);
  });

  test('a vertical scrollbar is detected on the right edge', () => {
    const block = box({ width: 400, height: 200 }, { width: 400, height: 200 }, { width: 400, height: 200 });
    const pane = box({ width: 400, height: 200 }, { width: 388, height: 198 }, { width: 388, height: 600 }, block);
    expect(isPointerOnScrollbar(pane, block, at(395, 100))).toBe(true);
  });

  test('the walk stops at the boundary element', () => {
    const outer = box({ width: 400, height: 200 }, { width: 398, height: 188 }, { width: 900, height: 188 });
    const block = box({ width: 400, height: 200 }, { width: 400, height: 200 }, { width: 400, height: 200 }, outer);
    expect(isPointerOnScrollbar(block, block, at(100, 195))).toBe(false);
  });
});
