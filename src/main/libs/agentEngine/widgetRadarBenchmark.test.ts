import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { canvasAlphaColor, CanvasRadarPalette } from '../../../shared/canvas/constants';
import { fixWidgetRadar } from './widgetRadarFix';

// Original SVG from diagnostic export edf8890b, without its HTML/bridge/session data.
const original = readFileSync(new URL('./fixtures/widgetRadarBenchmark.svg', import.meta.url), 'utf8').trim();
const candidatePoints = '340,186 494.1,279.9 403.5,417.4 265.9,431.9 185.9,279.9';
const benchmarkPoints = '340,204 477,285.5 424.6,446.5 265.9,431.9 203,285.5';
const candidateFill = canvasAlphaColor('var(--viz-blue-500)', CanvasRadarPalette.FillMixPct);
const polygons = (code: string): string[] => code.match(/<polygon\b[^>]*>/g) ?? [];
const benchmark = (code: string): string => polygons(code).find(tag => tag.includes(benchmarkPoints)) ?? '';
const candidate = (code: string): string => polygons(code).find(tag => tag.includes(candidatePoints)) ?? '';

describe('radar benchmark visibility', () => {
  test('recognizes one filled series and an unfilled benchmark without a chart hint', () => {
    const result = fixWidgetRadar(original);
    expect(result.fixed).toBeGreaterThan(0);
    expect(result.dataFixed).toBe(0);
    expect(result.code).toContain('data-chart="radar"');
    expect(candidate(result.code)).toContain(`fill:${candidateFill}`);
    expect(benchmark(result.code)).toBe(benchmark(original));
    expect(result.code.indexOf(candidatePoints)).toBeLessThan(result.code.indexOf(benchmarkPoints));
    // Both series stay below their data points and annotations.
    expect(result.code.indexOf(benchmarkPoints)).toBeLessThan(result.code.indexOf('<circle'));
    expect(polygons(result.code).slice(0, 5).map(tag => /points="([^"]*)"/.exec(tag)?.[1]))
      .toEqual(polygons(original).slice(0, 5).map(tag => /points="([^"]*)"/.exec(tag)?.[1]));
    expect(polygons(result.code).slice(0, 5).every(tag => tag.includes('stroke-dasharray:none'))).toBe(true);
    expect(result.code.match(/<(?:circle|line|text)\b[^>]*>/g))
      .toEqual(original.match(/<(?:circle|line|text)\b[^>]*>/g));
  });

  test('preserves an explicit fill:none benchmark when radar is already marked', () => {
    const marked = original.replace('<svg ', '<svg data-chart="radar" ');
    const result = fixWidgetRadar(marked);
    expect(benchmark(result.code)).toBe(benchmark(original));
    expect(benchmark(result.code)).toContain('stroke-dasharray:4 3');
    expect(benchmark(result.code)).toContain('fill:none');
    expect(candidate(result.code)).toContain(`fill:${candidateFill}`);
  });

  test('keepFill preserves chosen colors but still raises the benchmark above the fill', () => {
    const result = fixWidgetRadar(original, '', { keepFill: true });
    expect(candidate(result.code)).toBe(candidate(original));
    expect(benchmark(result.code)).toBe(benchmark(original));
    expect(result.code.indexOf(candidatePoints)).toBeLessThan(result.code.indexOf(benchmarkPoints));
  });

  test('the benchmark stays above an emphasized filled series', () => {
    const emphasized = original.replace('stroke:var(--viz-blue-500);stroke-width:1.5',
      'stroke:var(--viz-blue-500);stroke-width:3');
    const result = fixWidgetRadar(emphasized);
    expect(candidate(result.code)).toContain(canvasAlphaColor('var(--viz-blue-500)', CanvasRadarPalette.EmphasisFillMixPct));
    expect(result.code.indexOf(candidatePoints)).toBeLessThan(result.code.indexOf(benchmarkPoints));
  });

  test('repeated repair is idempotent', () => {
    const first = fixWidgetRadar(original);
    expect(fixWidgetRadar(first.code)).toEqual({ code: first.code, fixed: 0, dataFixed: 0 });
  });

  test('regular grid polygons alone do not count as a second data series', () => {
    const singleSeries = original.replace(benchmark(original), '');
    expect(fixWidgetRadar(singleSeries)).toEqual({ code: singleSeries, fixed: 0, dataFixed: 0 });
  });

  test('an unrelated unfilled shape off the radar spokes does not trigger repair', () => {
    const unrelated = original.replace(benchmarkPoints, '10,10 20,10 40,25 20,40 10,20');
    expect(fixWidgetRadar(unrelated)).toEqual({ code: unrelated, fixed: 0, dataFixed: 0 });
  });

  test('does not move polygons across groups with inherited styles', () => {
    const grouped = original.replace(benchmark(original), `<g opacity="0.8">${benchmark(original)}</g>`);
    const result = fixWidgetRadar(grouped);
    expect(result.code).toContain(`<g opacity="0.8">${benchmark(original)}</g>`);
    expect(candidate(result.code)).toContain(`fill:${candidateFill}`);
    expect(result.code.indexOf(benchmarkPoints)).toBeLessThan(result.code.indexOf(candidatePoints));
  });
});
