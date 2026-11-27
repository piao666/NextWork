import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  measureDigitWidth, measureDigitWidthResult, MeasureSource, measureText, measureTextResult, metricTwinOf,
  resetMeasureCache, setShapedAdvanceRuntimeForTests,
} from './officeMeasure';

/** Deterministic shaped advances: 0.55em per glyph, close to a real digit's advance. */
const EM_ADVANCE = 0.55;
const PER_GLYPH = (sizePt: number) => sizePt * EM_ADVANCE * (96 / 72);

interface ShapedStub { calls: string[] }

function installShapedRuntime(): ShapedStub {
  const stub: ShapedStub = { calls: [] };
  setShapedAdvanceRuntimeForTests({
    async measure(twin, sizePt, text) {
      stub.calls.push(`${twin}|${sizePt}|${text}`);
      return text.length * PER_GLYPH(sizePt);
    },
  });
  return stub;
}

/** A canvas whose digits are all `width` wide and whose other text is `width` per character. */
function installCanvas(digitWidth: number): void {
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => ({
        font: '',
        measureText: (text: string) => ({ width: /^\d$/.test(text) ? digitWidth : text.length * digitWidth }),
      }),
    }),
  });
}

afterEach(() => {
  setShapedAdvanceRuntimeForTests(undefined);
  vi.unstubAllGlobals();
  resetMeasureCache();
});

describe('metric twins', () => {
  test('Office Latin families resolve to the bundled face with the same advances', () => {
    expect(metricTwinOf('Calibri')).toBe('Carlito');
    expect(metricTwinOf('  TIMES NEW ROMAN ')).toBe('LiberationSerif');
  });

  test('CJK families have no twin: no bundled face has their advances', () => {
    expect(metricTwinOf('宋体')).toBeUndefined();
    expect(metricTwinOf(undefined)).toBeUndefined();
  });
});

describe('measureText', () => {
  test('shaped advances answer, and the surface is reported', async () => {
    installShapedRuntime();
    installCanvas(6);
    const result = await measureTextResult('Calibri', 11, 'abc');
    expect(result.source).toBe(MeasureSource.HarfBuzz);
    expect(result.value).toBeCloseTo(3 * PER_GLYPH(11), 6);
  });

  test('a repeated query is served from the cache', async () => {
    const runtime = installShapedRuntime();
    installCanvas(6);
    await measureText('Calibri', 11, 'hello');
    await measureText('Calibri', 11, 'hello');
    expect(runtime.calls).toHaveLength(1);
  });

  test('size and text are part of the cache key', async () => {
    const runtime = installShapedRuntime();
    installCanvas(6);
    await measureText('Calibri', 11, 'hello');
    await measureText('Calibri', 12, 'hello');
    await measureText('Calibri', 11, 'hellp');
    expect(runtime.calls).toHaveLength(3);
  });

  test('without a shaped answer the canvas measures, marked as a fallback', async () => {
    setShapedAdvanceRuntimeForTests({ measure: async () => undefined });
    installCanvas(6);
    const result = await measureTextResult('Calibri', 11, 'abc');
    expect(result).toEqual({ value: 18, source: MeasureSource.Fallback });
  });

  test('a family with no twin never reaches the shaper', async () => {
    const runtime = installShapedRuntime();
    installCanvas(6);
    const result = await measureTextResult('宋体', 12, '汉字');
    expect(result.source).toBe(MeasureSource.Fallback);
    expect(runtime.calls).toHaveLength(0);
  });

  test('text the bundled twin cannot draw is measured on the canvas instead', async () => {
    const runtime = installShapedRuntime();
    installCanvas(6);
    // A Latin twin has no ideographs: shaping it would report .notdef advances.
    const result = await measureTextResult('Calibri', 12, '汉字');
    expect(result.source).toBe(MeasureSource.Fallback);
    expect(runtime.calls).toHaveLength(0);
  });

  test('with no canvas and no shaper the width is unknown, not invented', async () => {
    const result = await measureTextResult('宋体', 12, '汉字');
    expect(result).toEqual({ value: undefined, source: MeasureSource.Unavailable });
    expect(await measureText('宋体', 12, '汉字')).toBe(0);
  });

  test('empty text is zero wide and costs nothing', async () => {
    const runtime = installShapedRuntime();
    expect(await measureText('Calibri', 11, '')).toBe(0);
    expect(runtime.calls).toHaveLength(0);
  });
});

describe('measureDigitWidth', () => {
  test('the widest digit is measured through the shaper', async () => {
    const runtime = installShapedRuntime();
    installCanvas(6);
    const width = await measureDigitWidth('Calibri', 11);
    expect(width).toBeCloseTo(PER_GLYPH(11), 2);
    expect(runtime.calls).toHaveLength(10);
  });

  test('the shaped digit width matches the canvas when both measure the same face', async () => {
    installShapedRuntime();
    // The canvas stands in for the same face: 0.55em of an 11pt em is the same number either way.
    installCanvas(PER_GLYPH(11));
    const result = await measureDigitWidthResult('Calibri', 11);
    expect(result.source).toBe(MeasureSource.HarfBuzz);
    expect(result.value).toBeCloseTo(PER_GLYPH(11), 2);
  });

  test('the fallback keeps the canvas answer, rounded to two places', async () => {
    setShapedAdvanceRuntimeForTests({ measure: async () => undefined });
    installCanvas(7.434567);
    const result = await measureDigitWidthResult('Calibri', 11);
    expect(result).toEqual({ value: 7.43, source: MeasureSource.Fallback });
  });

  test('CJK digit width stays on the canvas', async () => {
    installCanvas(8.88);
    expect(await measureDigitWidth('宋体', 12)).toBe(8.88);
  });
});