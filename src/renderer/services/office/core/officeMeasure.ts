/**
 * One measurement surface for every Office editor.
 *
 * Widths come from HarfBuzz — the shaper and the bundled metric-compatible faces the Word layout
 * already measures with — so a column width or a digit advance is the number the painted glyphs
 * really have. The canvas is the FALLBACK, not a second truth: it reports whatever the browser
 * matched for an Office family this machine may not have, and that substitution is exactly the
 * drift this module exists to remove.
 *
 * Nothing here starts HarfBuzz. The Word chain owns initialisation (`prepareWordLayout`), which
 * keeps this module off the sheet and slide startup path: until the runtime is up every query
 * answers from the canvas, and only queries made afterwards take the shaped path.
 */

import type { HarfBuzzTextShaper, ResolvedFont, ShapingEnvironment } from '@docx-editor.dev/core/layout';

/** CSS pixels per point: what a measured advance has to be reported in. */
const PX_PER_POINT = 96 / 72;
/** Distinct (family, size, text) results retained before the oldest is dropped. */
const CACHE_LIMIT = 5000;
/** Fixed-point units per point — the engine's own scale, so summing adds no rounding of its own. */
const FIXED_POINT_SCALE = 1000;
/** Fingerprinted with every shaped run; the Unicode version this engine's tables were built from. */
const UNICODE_DATA_VERSION = '16.0.0';
const MAX_FACE_BYTES = 64 * 1024 * 1024;
const DIGITS = '0123456789';

/** Which surface produced a width. */
export const MeasureSource = { HarfBuzz: 'harfbuzz', Fallback: 'fallback', Unavailable: 'unavailable' } as const;
export type MeasureSource = typeof MeasureSource[keyof typeof MeasureSource];

export interface MeasureResult {
  /** Width in CSS pixels, or undefined when no surface could measure the text. */
  readonly value: number | undefined;
  readonly source: MeasureSource;
}

const FONT_URLS = import.meta.glob('../../../assets/office-fonts/*.{ttf,otf}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

/**
 * Office family → bundled face whose advances are the ones Office paints.
 *
 * Mirrors the Word chain's table so both lanes measure the same glyphs. CJK families are absent
 * on purpose: no bundled face has 宋体's advances, so those keep coming from the canvas, which
 * measures the face that is actually painted.
 */
const METRIC_TWINS: Readonly<Record<string, string>> = Object.fromEntries([
  ...['calibri', 'carlito'].map(name => [name, 'Carlito']),
  ...['cambria', 'caladea'].map(name => [name, 'Caladea']),
  ...['arial', 'helvetica', 'arial mt', 'arimo', 'liberation sans'].map(name => [name, 'LiberationSans']),
  ...['times new roman', 'times', 'tinos', 'liberation serif'].map(name => [name, 'LiberationSerif']),
  ...['courier new', 'courier', 'cousine', 'liberation mono'].map(name => [name, 'LiberationMono']),
]);

/** The bundled face standing in for an Office family, when one has identical advances. */
export function metricTwinOf(family: string | undefined): string | undefined {
  return family ? METRIC_TWINS[family.trim().toLowerCase()] : undefined;
}

const cache = new Map<string, MeasureResult>();

function remember(key: string, result: MeasureResult): MeasureResult {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, result);
  return result;
}

/** Drop every cached width. A font arriving, or the runtime coming up, changes what is true. */
export function resetMeasureCache(): void {
  cache.clear();
}

/**
 * The shaped-advance path, injectable so tests can supply deterministic advances.
 *
 * Production never installs one: the real runtime is built lazily below from the very HarfBuzz
 * build the Word editor shapes with.
 */
export interface ShapedAdvanceRuntime {
  /** Advance width of `text` in the bundled face for `twin`, in CSS pixels. */
  measure(twin: string, sizePt: number, text: string): Promise<number | undefined>;
}

let injectedRuntime: ShapedAdvanceRuntime | undefined;
let builtRuntime: Promise<ShapedAdvanceRuntime | undefined> | undefined;

/** Test seam: replace the shaped runtime. `undefined` restores the real one. */
export function setShapedAdvanceRuntimeForTests(runtime: ShapedAdvanceRuntime | undefined): void {
  injectedRuntime = runtime;
  builtRuntime = undefined;
  cache.clear();
}

/** The bundled twins carry Latin only: text needing another script must not be shaped with them. */
const NON_LATIN = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF\u{20000}-\u{3FFFF}]/u;

function faceUrl(twin: string): string | undefined {
  return Object.entries(FONT_URLS).find(([file]) => /\/(?:ttf|otf)$/.test(file) && file.includes(`/${twin}-Regular.`))?.[1];
}

async function fetchFont(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Bundled measure font unavailable');
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * The real runtime: one shaper for the module's lifetime, one admitted face per bundled twin.
 *
 * Faces are WASM allocations the garbage collector cannot reclaim, so the cache is bounded and
 * the shaper is created once rather than per query.
 */
async function buildRuntime(): Promise<ShapedAdvanceRuntime | undefined> {
  if (injectedRuntime) return injectedRuntime;
  // Ask the lightweight entry first: on a sheet-only session nothing ever started HarfBuzz, and
  // the editor half of the engine should not be pulled in to find that out.
  const layout = await import('@docx-editor.dev/core/layout');
  if (!layout.isHarfBuzzInitialized()) return undefined;
  const editor = await import('@docx-editor.dev/core/editor');

  let shaper: HarfBuzzTextShaper | undefined;
  const faces = new Map<string, Promise<{ font: ResolvedFont; environment: ShapingEnvironment } | undefined>>();
  let epoch = 0;

  async function admit(twin: string) {
    const url = faceUrl(twin);
    if (!url) return undefined;
    const source = editor.createFontSource(await fetchFont(url), { family: twin, weight: 400, style: 'normal' }, { id: `office-measure:${twin}`, maxFontBytes: MAX_FACE_BYTES });
    if ('failure' in source) return undefined;
    const snapshot = layout.createFontResourceSnapshot({
      epoch: ++epoch,
      maxFontBytes: MAX_FACE_BYTES,
      resources: [source.source],
      validateFont: layout.harfBuzzFontValidator,
    });
    const font = snapshot.resolve(source.source.request);
    if ('code' in font) return undefined;
    const environment = layout.createShapingEnvironment({
      font,
      variationAxes: {},
      shapingLibrary: layout.HARFBUZZ_SHAPING_LIBRARY,
      unicodeDataVersion: UNICODE_DATA_VERSION,
      normalization: 'none',
      script: 'Latn',
      language: 'en',
      direction: 'ltr',
      features: {},
      fallbackOrder: [],
      fixedPointScale: FIXED_POINT_SCALE,
      roundingMode: 'halfToEven',
    });
    return { font, environment };
  }

  function face(twin: string) {
    let loading = faces.get(twin);
    if (!loading) {
      loading = admit(twin);
      faces.set(twin, loading);
      // Bundled faces either load or they are not in the build: keep the refusal so a missing
      // file does not re-fetch on every query.
      loading.catch(error => console.warn(`[OfficeMeasure] Could not measure with ${twin}:`, error));
    }
    return loading;
  }

  return {
    async measure(twin, sizePt, text) {
      const admitted = await face(twin);
      if (!admitted) return undefined;
      shaper ??= layout.createHarfBuzzTextShaper({ maxCachedFaces: 8, maxCachedFontBytes: MAX_FACE_BYTES, maxCachedShapes: 512 });
      const run = shaper.shape({
        text, fontSizeHalfPoints: Math.round(sizePt * 2), bidiLevel: 0, environment: admitted.environment,
      });
      let points = 0;
      for (const glyph of run.glyphs) points += glyph.advanceX / FIXED_POINT_SCALE;
      return Number.isFinite(points) ? points * PX_PER_POINT : undefined;
    },
  };
}

function runtime(): Promise<ShapedAdvanceRuntime | undefined> {
  builtRuntime ??= buildRuntime().then(ready => {
    // Not being initialised is a state, not a result: the Word chain may start HarfBuzz later,
    // and then the next query must take the shaped path rather than keep the fallback forever.
    if (!ready) builtRuntime = undefined;
    return ready;
  }).catch(error => {
    builtRuntime = undefined;
    console.warn('[OfficeMeasure] Shaped measurement unavailable:', error);
    return undefined;
  });
  return builtRuntime;
}

/**
 * The canvas fallback, unchanged from what the sheet lane always measured.
 *
 * Exported synchronously so a caller that needs a number right now (before any await can yield)
 * keeps a way to get the pre-existing answer.
 */
export function measureTextWithCanvas(family: string | undefined, sizePt: number | undefined, text: string): MeasureResult {
  const context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!context) return { value: undefined, source: MeasureSource.Unavailable };
  context.font = `${sizePt ?? 11}pt "${family ?? 'Calibri'}", sans-serif`;
  const width = context.measureText(text).width;
  return Number.isFinite(width) && width >= 0 ? { value: width, source: MeasureSource.Fallback } : { value: undefined, source: MeasureSource.Unavailable };
}

/** The widest digit on the canvas, rounded the way the sheet lane rounds it. */
export function measureDigitWidthWithCanvas(family: string | undefined, sizePt: number | undefined): MeasureResult {
  const context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!context) return { value: undefined, source: MeasureSource.Unavailable };
  context.font = `${sizePt ?? 11}pt "${family ?? 'Calibri'}", sans-serif`;
  const width = Math.max(...DIGITS.split('').map(digit => context.measureText(digit).width));
  return Number.isFinite(width) && width > 0 ? { value: round(width), source: MeasureSource.Fallback } : { value: undefined, source: MeasureSource.Unavailable };
}

const round = (value: number): number => Math.round(value * 100) / 100;

/** Advance width of `text` in the face Office would paint, with the surface that answered. */
export async function measureTextResult(family: string | undefined, sizePt: number | undefined, text: string): Promise<MeasureResult> {
  if (!text) return { value: 0, source: MeasureSource.HarfBuzz };
  const key = `text|${family ?? ''}|${sizePt ?? 11}|${text}`;
  const hit = cache.get(key);
  if (hit) return remember(key, hit);
  const twin = metricTwinOf(family);
  // A bundled twin has no ideographs or hangul: shaping them there would report .notdef widths.
  if (twin && !NON_LATIN.test(text)) {
    const shaped = await runtime().then(ready => ready?.measure(twin, sizePt ?? 11, text));
    if (shaped !== undefined && Number.isFinite(shaped)) return remember(key, { value: shaped, source: MeasureSource.HarfBuzz });
    // Not remembered: the shaper may come up later, and a cached fallback would outlive it.
    return measureTextWithCanvas(family, sizePt, text);
  }
  return remember(key, measureTextWithCanvas(family, sizePt, text));
}

/**
 * Width `text` occupies in CSS pixels.
 *
 * Shaped advances when HarfBuzz is up and the family has a bundled twin; the canvas otherwise, so
 * a caller never waits on a runtime it does not need.
 */
export async function measureText(family: string, sizePt: number, text: string): Promise<number> {
  return (await measureTextResult(family, sizePt, text)).value ?? 0;
}

/**
 * Widest digit of the default font as the grid paints it, in CSS pixels — the unit Excel's stored
 * column widths are calibrated against.
 */
export async function measureDigitWidthResult(family: string | undefined, sizePt: number | undefined): Promise<MeasureResult> {
  const key = `digit|${family ?? ''}|${sizePt ?? 11}`;
  const hit = cache.get(key);
  if (hit) return remember(key, hit);
  const twin = metricTwinOf(family);
  if (twin) {
    const ready = await runtime();
    let widest: number | undefined;
    for (const digit of DIGITS) {
      const width = await ready?.measure(twin, sizePt ?? 11, digit);
      if (width === undefined || !Number.isFinite(width)) { widest = undefined; break; }
      widest = Math.max(widest ?? 0, width);
    }
    if (widest !== undefined && widest > 0) return remember(key, { value: round(widest), source: MeasureSource.HarfBuzz });
    // Not remembered, for the same reason as text: the shaper can still arrive.
    return measureDigitWidthWithCanvas(family, sizePt);
  }
  return remember(key, measureDigitWidthWithCanvas(family, sizePt));
}

export async function measureDigitWidth(family: string | undefined, sizePt: number | undefined): Promise<number | undefined> {
  return (await measureDigitWidthResult(family, sizePt)).value;
}