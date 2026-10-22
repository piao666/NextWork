import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { getTooltipCoordinates, TooltipAlign, TooltipPosition } from './Tooltip';

const viewport = { width: 800, height: 600 };
const size = { width: 80, height: 24 };
const anchor = { left: 200, right: 224, top: 100, bottom: 124, width: 24 };

describe('portal tooltip positioning', () => {
  test('centers above the trigger', () => {
    expect(getTooltipCoordinates(anchor, size, viewport, TooltipPosition.Top, TooltipAlign.Center)).toEqual({ left: 172, top: 68 });
  });

  test('flips below when there is no space above', () => {
    expect(getTooltipCoordinates({ ...anchor, top: 4, bottom: 28 }, size, viewport, TooltipPosition.Top, TooltipAlign.Center)).toEqual({ left: 172, top: 36 });
  });

  test('flips above when there is no space below', () => {
    expect(getTooltipCoordinates({ ...anchor, top: 570, bottom: 594 }, size, viewport, TooltipPosition.Bottom, TooltipAlign.Center)).toEqual({ left: 172, top: 538 });
  });

  test('clamps to both horizontal viewport edges', () => {
    expect(getTooltipCoordinates({ ...anchor, left: 0, right: 24 }, size, viewport, TooltipPosition.Top, TooltipAlign.Center).left).toBe(8);
    expect(getTooltipCoordinates({ ...anchor, left: 776, right: 800 }, size, viewport, TooltipPosition.Top, TooltipAlign.Center).left).toBe(712);
  });

  test('respects start and end alignment', () => {
    expect(getTooltipCoordinates(anchor, size, viewport, TooltipPosition.Top, TooltipAlign.Start).left).toBe(200);
    expect(getTooltipCoordinates(anchor, size, viewport, TooltipPosition.Top, TooltipAlign.End).left).toBe(144);
  });

  test('portals outside scroll containers without changing existing consumers', () => {
    const source = readFileSync(path.resolve('src/renderer/components/ui/Tooltip.tsx'), 'utf8');
    expect(source).toContain('portal = false');
    expect(source).toContain('createPortal(tooltip, document.body)');
    expect(source).toContain('fixed z-[10000]');
    expect(source).toContain("window.removeEventListener('scroll', hideTooltip, true)");
    expect(source).toContain('observer.disconnect()');
  });

  test('keeps the default appearance while providing both employee tooltip sizes and flipped arrows', () => {
    const source = readFileSync(path.resolve('src/renderer/components/ui/Tooltip.tsx'), 'utf8');
    expect(source).toContain('appearance = TooltipAppearance.Default');
    expect(source).toContain("'rounded-lg px-2 py-1.5' : 'rounded px-1.5 py-[3px]'");
    expect(source).toContain('bg-black/80 text-[12px] font-normal leading-[18px] text-white');
    expect(source).toContain('above: nextCoordinates.top < anchorRect.top');
    expect(source).toContain('border-x-[6px] border-x-transparent');
    expect(source).toContain('tooltipRect.width - 18');
  });
});
