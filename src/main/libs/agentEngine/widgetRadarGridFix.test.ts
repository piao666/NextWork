import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { CanvasRadarPalette } from '../../../shared/canvas/constants';
import { fixWidgetRadar } from './widgetRadarFix';
import { fixWidgetRadarGrid } from './widgetRadarGridFix';

// Only the generated SVG is retained; no session, bridge or user profile data.
const original = readFileSync(new URL('./fixtures/widgetRadarGrid.svg', import.meta.url), 'utf8').trim();
const polygons = (svg: string): string[] => svg.match(/<polygon\b[^>]*>/g) ?? [];
const marks = (svg: string): string[] => svg.match(/<(?:circle|text)\b[^>]*>/g) ?? [];
const points = (tag: string): string | undefined => /points="([^"]*)"/.exec(tag)?.[1];

describe('missing radar polygon grid', () => {
  test('repairs the line-only field SVG with five closed, solid grey rings behind the data', () => {
    const result = fixWidgetRadar(original);
    const rings = polygons(result.code).slice(0, CanvasRadarPalette.GridLevels);
    expect(rings).toHaveLength(5);
    expect(polygons(result.code).slice(5)).toEqual(polygons(original));
    expect(result.dataFixed).toBe(0);
    expect(marks(result.code)).toEqual(marks(original));
    for (const ring of rings) {
      expect(ring).toContain('fill:none');
      expect(ring).toContain('stroke:var(--viz-border-default, #cbd5e1)');
      expect(ring).toContain('stroke-width:1');
      expect(ring).toContain('stroke-dasharray:none');
      expect(ring).toContain('stroke-opacity:1;opacity:1');
    }
    expect(points(rings[0])).toBe('313.4,171.4 340,152 366.6,171.4 356.4,202.6 323.6,202.6');
    expect(points(rings[4])).toBe('207,137 340,40 473,137 422,293 258,293');
    expect(result.code.match(/<line\b/g)).toHaveLength(10);
    expect(result.code).not.toContain('x1="340" y1="152"');
    expect(result.code).not.toContain('x1="340" y1="124"');
  });

  test('a second pass leaves the repaired grid and all data unchanged', () => {
    const first = fixWidgetRadar(original);
    expect(fixWidgetRadar(first.code)).toEqual({ code: first.code, fixed: 0, dataFixed: 0 });
  });

  test('keepFill still repairs the missing scale without changing series colors', () => {
    const result = fixWidgetRadar(original, '', { keepFill: true });
    expect(polygons(result.code).slice(5)).toEqual(polygons(original));
    expect(result.fixed).toBeGreaterThan(0);
  });

  test('accepts reversed spoke endpoints and single-quoted attributes', () => {
    const reversed = original.replace(/x1="340" y1="180" x2="(\d+)" y2="(\d+)"/g,
      'x1="$1" y1="$2" x2="340" y2="180"').replaceAll('"', "'");
    const result = fixWidgetRadarGrid(reversed);
    expect(polygons(result.svg)).toHaveLength(7);
  });

  test('preserves annotation lines that are not marked as grid lines', () => {
    const annotation = '<line x1="400" y1="240" x2="420" y2="260" stroke="black"/>';
    const result = fixWidgetRadarGrid(original.replace('</svg>', `${annotation}</svg>`));
    expect(result.svg).toContain(annotation);
  });

  test.each([
    ['another chart kind', original.replace('data-chart="radar"', 'data-chart="line"')],
    ['no chart kind', original.replace('data-chart="radar"', '')],
    ['transformed groups', original.replace('<g>', '<g transform="translate(10,20)">')],
    ['CSS transforms', original.replace('<g>', '<g style="transform:translate(10px,20px)">')],
    ['existing polygon grid', original.replace('<g>', '<polygon points="340,40 473,137 422,293 258,293 207,137" fill="none"/><g>')],
    ['path grid', original.replace('<g>', '<path d="M340 40 L473 137 L422 293 L258 293 L207 137 Z" fill="none"/><g>')],
    ['unequal spoke radii', original.replaceAll('x2="473"', 'x2="573"')],
    ['missing spoke', original.replace(/<line[^>]*x2="207"[^>]*\/>/g, '')],
  ])('does not guess a scale for %s', (_name, svg) => {
    expect(fixWidgetRadarGrid(svg)).toEqual({ svg, fixed: 0 });
  });
});
