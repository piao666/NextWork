import { measureDigitWidth as measureDigitWidthShaped, measureDigitWidthWithCanvas } from '../core/officeMeasure';

/**
 * Widest digit of the default font as the grid will paint it, in CSS pixels.
 *
 * Kept synchronous because the importer needs the number before it can lay out a single column;
 * it is the canvas measurement this call has always returned. {@link measureDigitWidthNow} asks
 * the shared surface instead, which measures the bundled metric-compatible face with HarfBuzz
 * once that is up, so a substitute face cannot inflate every column width.
 */
export function measureDigitWidth(family: string | undefined, sizePt: number | undefined): number | undefined {
  return measureDigitWidthWithCanvas(family ?? 'Calibri', sizePt ?? 11).value;
}

/** The same measurement through the shared surface: shaped when possible, canvas otherwise. */
export function measureDigitWidthNow(family: string | undefined, sizePt: number | undefined): Promise<number | undefined> {
  return measureDigitWidthShaped(family, sizePt);
}