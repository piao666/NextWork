import type { NativeImage, Rectangle } from 'electron';

import { LibraryThumbnailVisualThreshold } from './libraryThumbnailValidation';
import {
  getLibraryThumbnailPresentationStampColor,
  LibraryThumbnailError,
  LibraryThumbnailFailureCode,
  LibraryThumbnailLimits,
  LibraryThumbnailPresentationStamp,
} from '../../shared/library/thumbnail';

interface ThumbnailPresentationWebContents {
  beginFrameSubscription: (
    onlyDirty: boolean,
    callback: (image: NativeImage, dirtyRect: Rectangle) => void,
  ) => void;
  endFrameSubscription: () => void;
  invalidate: () => void;
  isDestroyed: () => boolean;
}

export interface LibraryThumbnailPresentationExpectation {
  width: number;
  height: number;
  renderGeneration: number;
  // HTML thumbnails render into a cross-process (sandboxed srcdoc) iframe whose
  // first composited pixels can lag the renderer's "load complete" signal by
  // several hundred ms. With this flag, frames that pass the stamp check are
  // additionally rejected until the content region shows any luminance
  // variance, so the capture never lands on the pre-iframe blank fill.
  requireDivergentContent?: boolean;
}

const isWithinTolerance = (actual: number, expected: number): boolean => (
  Math.abs(actual - expected) <= LibraryThumbnailPresentationStamp.ColorTolerance
);

interface ThumbnailBitmapGeometry {
  bitmapWidth: number;
  bitmapHeight: number;
  horizontalScale: number;
  verticalScale: number;
}

const resolveThumbnailBitmapGeometry = (
  bitmap: Uint8Array,
  expectation: LibraryThumbnailPresentationExpectation,
): ThumbnailBitmapGeometry | null => {
  if (bitmap.length % 4 !== 0) return null;
  const pixelCount = bitmap.length / 4;
  const expectedHeight = expectation.height + LibraryThumbnailPresentationStamp.Height;
  const expectedAspectRatio = expectation.width / expectedHeight;
  const bitmapWidth = Math.round(Math.sqrt(pixelCount * expectedAspectRatio));
  const bitmapHeight = Math.round(pixelCount / bitmapWidth);
  if (bitmapWidth * bitmapHeight !== pixelCount) return null;
  const horizontalScale = bitmapWidth / expectation.width;
  const verticalScale = bitmapHeight / expectedHeight;
  if (
    horizontalScale < 1
    || verticalScale < 1
    || Math.abs(horizontalScale - verticalScale) > 0.05
  ) return null;
  return { bitmapWidth, bitmapHeight, horizontalScale, verticalScale };
};

const hasStampInBitmap = (
  bitmap: Uint8Array,
  geometry: ThumbnailBitmapGeometry,
  expectation: LibraryThumbnailPresentationExpectation,
): boolean => {
  const color = getLibraryThumbnailPresentationStampColor(expectation.renderGeneration);
  const stampStartY = Math.round(expectation.height * geometry.verticalScale);
  const stampPixelHeight = Math.max(
    1,
    Math.round(LibraryThumbnailPresentationStamp.Height * geometry.verticalScale),
  );
  const sampleY = Math.min(geometry.bitmapHeight - 1, stampStartY + Math.floor(stampPixelHeight / 2));
  const sampleXs = [0.2, 0.5, 0.8].map(ratio => (
    Math.min(geometry.bitmapWidth - 1, Math.floor(expectation.width * geometry.horizontalScale * ratio))
  ));
  return sampleXs.every(sampleX => {
    const offset = ((sampleY * geometry.bitmapWidth) + sampleX) * 4;
    return isWithinTolerance(bitmap[offset] ?? -1, color.blue)
      && isWithinTolerance(bitmap[offset + 1] ?? -1, color.green)
      && isWithinTolerance(bitmap[offset + 2] ?? -1, color.red);
  });
};

export const hasLibraryThumbnailPresentationStamp = (
  image: NativeImage,
  expectation: LibraryThumbnailPresentationExpectation,
): boolean => {
  const size = image.getSize();
  if (size.width < expectation.width || size.height < expectation.height) return false;
  const bitmap = image.toBitmap();
  const geometry = resolveThumbnailBitmapGeometry(bitmap, expectation);
  if (!geometry) return false;
  return hasStampInBitmap(bitmap, geometry, expectation);
};

/**
 * A sandboxed srcdoc iframe composites out-of-process, so the first frames the
 * parent receives can predate the iframe's rasterized pixels and show only the
 * uniform blank fill. Content has arrived once the non-stamp region shows any
 * luminance variance beyond the uniform-blank threshold — dark pages gain
 * light text, light pages gain dark text, either way the range opens up.
 */
/**
 * Diagnostics only — never used to accept or reject a frame. Reports the visible
 * sample count and luminance range of the same content region
 * `hasDivergentThumbnailContent` scores, which separates the two faults that
 * both surface as a capture timeout: a bitmap whose every sample has alpha <= 8
 * means `capturePage` handed back a frame nothing was composited into (the
 * window was never drawn), whereas a drawn-but-uniform page still yields
 * visible samples with a near-zero range.
 */
const sampleThumbnailBitmap = (
  bitmap: Uint8Array,
  expectation: LibraryThumbnailPresentationExpectation,
): { visibleSamples: number; luminanceRange: number } => {
  const geometry = resolveThumbnailBitmapGeometry(bitmap, expectation);
  if (!geometry) return { visibleSamples: 0, luminanceRange: -1 };
  const contentRowLimit = Math.floor(expectation.height * geometry.verticalScale);
  const pixelCount = Math.floor(bitmap.length / 4);
  const sampleStep = Math.max(
    1,
    Math.floor(pixelCount / LibraryThumbnailVisualThreshold.MaxSamples),
  );
  let visibleSamples = 0;
  let minimumLuminance = 255;
  let maximumLuminance = 0;
  for (let pixel = 0; pixel < pixelCount; pixel += sampleStep) {
    if (Math.floor(pixel / geometry.bitmapWidth) >= contentRowLimit) continue;
    const offset = pixel * 4;
    if (bitmap[offset + 3] <= 8) continue;
    // Electron returns a premultiplied BGRA bitmap.
    const luminance = Math.round(
      (bitmap[offset + 2] * 0.2126) + (bitmap[offset + 1] * 0.7152) + (bitmap[offset] * 0.0722),
    );
    visibleSamples += 1;
    minimumLuminance = Math.min(minimumLuminance, luminance);
    maximumLuminance = Math.max(maximumLuminance, luminance);
  }
  return {
    visibleSamples,
    luminanceRange: visibleSamples === 0 ? -1 : maximumLuminance - minimumLuminance,
  };
};

export const hasDivergentThumbnailContent = (
  bitmap: Uint8Array,
  expectation: LibraryThumbnailPresentationExpectation,
): boolean => {
  const geometry = resolveThumbnailBitmapGeometry(bitmap, expectation);
  if (!geometry) return false;
  const contentRowLimit = Math.floor(expectation.height * geometry.verticalScale);
  const pixelCount = Math.floor(bitmap.length / 4);
  const sampleStep = Math.max(
    1,
    Math.floor(pixelCount / LibraryThumbnailVisualThreshold.MaxSamples),
  );
  let sampledPixels = 0;
  let minimumLuminance = 255;
  let maximumLuminance = 0;
  for (let pixel = 0; pixel < pixelCount; pixel += sampleStep) {
    if (Math.floor(pixel / geometry.bitmapWidth) >= contentRowLimit) continue;
    const offset = pixel * 4;
    if (bitmap[offset + 3] <= 8) continue;
    // Electron returns a premultiplied BGRA bitmap.
    const blue = bitmap[offset];
    const green = bitmap[offset + 1];
    const red = bitmap[offset + 2];
    const luminance = Math.round((red * 0.2126) + (green * 0.7152) + (blue * 0.0722));
    sampledPixels += 1;
    minimumLuminance = Math.min(minimumLuminance, luminance);
    maximumLuminance = Math.max(maximumLuminance, luminance);
  }
  if (sampledPixels === 0) return false;
  return maximumLuminance - minimumLuminance > LibraryThumbnailVisualThreshold.UniformLuminanceRange;
};

export const waitForCommittedThumbnailPresentation = (
  webContents: ThumbnailPresentationWebContents,
  timeoutMs: number,
  expectation?: LibraryThumbnailPresentationExpectation,
): Promise<NativeImage> => new Promise((resolve, reject) => {
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let presentedFrameCount = 0;

  const finish = (error?: Error, image?: NativeImage): void => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    if (!webContents.isDestroyed()) {
      try {
        webContents.endFrameSubscription();
      } catch {
        // The renderer can disappear while a frame is being delivered.
      }
    }
    if (error) reject(error);
    else if (image) resolve(image);
    else reject(new LibraryThumbnailError(
      LibraryThumbnailFailureCode.PresentationFailed,
      'Thumbnail presentation did not provide a frame',
    ));
  };

  timer = setTimeout(() => {
    finish(new LibraryThumbnailError(
      LibraryThumbnailFailureCode.PresentationTimeout,
      'Thumbnail presentation timed out',
    ));
  }, timeoutMs);

  try {
    webContents.beginFrameSubscription(false, image => {
      if (settled) return;
      if (expectation) {
        const bitmap = image.toBitmap();
        const geometry = resolveThumbnailBitmapGeometry(bitmap, expectation);
        const stampMatches = geometry !== null && hasStampInBitmap(bitmap, geometry, expectation);
        const contentReady = !expectation.requireDivergentContent
          || (geometry !== null && hasDivergentThumbnailContent(bitmap, expectation));
        if (stampMatches && contentReady) {
          finish(undefined, image);
          return;
        }
        try {
          webContents.invalidate();
        } catch (error) {
          finish(new LibraryThumbnailError(
            LibraryThumbnailFailureCode.PresentationFailed,
            error instanceof Error ? error.message : 'Thumbnail repaint failed',
          ));
        }
        return;
      }
      presentedFrameCount += 1;
      if (presentedFrameCount === 1) {
        try {
          webContents.invalidate();
        } catch (error) {
          finish(new LibraryThumbnailError(
            LibraryThumbnailFailureCode.PresentationFailed,
            error instanceof Error ? error.message : 'Thumbnail repaint failed',
          ));
        }
        return;
      }
      finish(undefined, image);
    });
    webContents.invalidate();
  } catch (error) {
    finish(new LibraryThumbnailError(
      LibraryThumbnailFailureCode.PresentationFailed,
      error instanceof Error ? error.message : 'Thumbnail presentation failed',
    ));
  }
});

interface ThumbnailCaptureWebContents {
  capturePage: (
    rect: Rectangle,
    options: { stayHidden: boolean; stayAwake: boolean },
  ) => Promise<NativeImage>;
  invalidate: () => void;
  isDestroyed: () => boolean;
}

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const withCaptureTimeout = (
  promise: Promise<NativeImage>,
  timeoutMs: number,
): Promise<NativeImage> => new Promise((resolve, reject) => {
  let settled = false;
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    reject(new LibraryThumbnailError(
      LibraryThumbnailFailureCode.CaptureTimeout,
      'Thumbnail capture timed out',
    ));
  }, timeoutMs);
  promise.then(
    image => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(image);
    },
    error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    },
  );
});

/**
 * Backoff between capture attempts: the gap between "the renderer resolved" and
 * "the compositor committed the frame it drew" is real. Measured on a 480x270
 * docx thumbnail (Windows, off-screen window): a capture taken the moment the
 * render resolved still held the *pre-fit* frame — the page at 1:1, top-left
 * aligned, cropped — while the same DOM captured ~150ms later was the correctly
 * scaled and centred page. Polling every 50ms never caught up inside the 3s
 * budget, because hammering invalidate+capturePage keeps interrupting the very
 * commit being waited for. So wait first, then double up to a ceiling.
 */
const captureRetryDelayMs = (attempt: number): number => Math.min(
  LibraryThumbnailLimits.PresentationRetryDelayMaxMs,
  LibraryThumbnailLimits.PresentationRetryDelayMs * (2 ** attempt),
);

/**
 * Captures the window until the presentation stamp of the current render
 * generation shows up in the pixels.
 *
 * The frame-subscription variant above depends on the compositor pushing frames
 * for a window parked off-screen. That holds on some Windows hosts and not
 * others (measured: identical Electron build, same OS version, one host
 * delivers the stamped frame and another delivers none within the 3s budget,
 * which surfaced as `presentation_timeout` on every non-PNG thumbnail). Asking
 * for pixels directly is what the macOS branch has always done and it does not
 * depend on the compositor scheduling frames, so all platforms poll captures
 * here instead.
 *
 * A frame whose stamp does not match the current render generation is an
 * earlier generation's picture — the page before the current document was laid
 * out and fitted. Returning it hands the user a thumbnail of the wrong state
 * (and the disk cache then keeps it for as long as the source file is
 * untouched), so it is never accepted as a fallback: the caller retries in a
 * fresh window and otherwise shows the file-type placeholder. HTML is stricter
 * still, because its sandboxed iframe can leave a blank first paint behind.
 */
export const captureCommittedThumbnailPresentation = async (
  webContents: ThumbnailCaptureWebContents,
  rect: Rectangle,
  presentationTimeoutMs: number,
  captureTimeoutMs: number,
  expectation: LibraryThumbnailPresentationExpectation,
): Promise<NativeImage> => {
  const deadline = Date.now() + presentationTimeoutMs;
  // Everything the loop saw, attempt by attempt. A timeout on its own says only
  // "3s elapsed"; these fields separate the faults that share that one symptom:
  // a capturePage call that rejected (the compositor/GPU fault — the call
  // itself fails), one that resolved with an empty image (the window never
  // painted), one whose bitmap size the geometry check rejects (the window's
  // scale factor and the capture rect disagree), one whose stamp does not match
  // the render generation (a stale frame), and one that clears both barriers
  // but is still the pre-iframe blank fill HTML refuses. Rejection and empty
  // image used to be folded into a single `imageEmpty` flag, which is exactly
  // the distinction a GPU fault needs.
  const timeline: Array<Record<string, unknown>> = [];
  let destroyed = false;
  for (let attempt = 0; ; attempt += 1) {
    if (webContents.isDestroyed()) {
      destroyed = true;
      break;
    }
    const attemptStartedAt = Date.now();
    const delayMs = captureRetryDelayMs(attempt);
    // Let the pending commit land before asking for pixels.
    await delay(delayMs);
    let image: NativeImage | undefined;
    let captureError: string | null = null;
    try {
      webContents.invalidate();
      image = await withCaptureTimeout(
        webContents.capturePage(rect, { stayHidden: true, stayAwake: true }),
        captureTimeoutMs,
      );
    } catch (error) {
      captureError = error instanceof LibraryThumbnailError
        ? `${error.code}: ${error.message}`
        : error instanceof Error
          ? `${error.name}: ${error.message}`
          : String(error);
      image = undefined;
    }
    const entry: Record<string, unknown> = {
      attempt: attempt + 1,
      delayMs,
      captureError,
      imageEmpty: !image || image.isEmpty(),
    };
    const pushEntry = (): void => {
      entry.elapsedMs = Date.now() - attemptStartedAt;
      timeline.push(entry);
    };
    if (image && !image.isEmpty()) {
      const size = image.getSize();
      const bitmap = image.toBitmap();
      const geometry = resolveThumbnailBitmapGeometry(bitmap, expectation);
      const stampMatched = geometry !== null && hasStampInBitmap(bitmap, geometry, expectation);
      const contentReady = !expectation.requireDivergentContent
        || (geometry !== null && hasDivergentThumbnailContent(bitmap, expectation));
      const sampled = sampleThumbnailBitmap(bitmap, expectation);
      entry.imageSize = `${size.width}x${size.height}`;
      entry.bitmapBytes = bitmap.length;
      // The resolved geometry, or null with the expected pixel count alongside
      // it — a null here means the bitmap the window handed back cannot be a
      // scaled capture of expectation.width x (expectation.height + stamp).
      entry.geometry = geometry === null
        ? null
        : `${geometry.bitmapWidth}x${geometry.bitmapHeight}`
          + ` h=${Math.round(geometry.horizontalScale * 1000) / 1000}`
          + ` v=${Math.round(geometry.verticalScale * 1000) / 1000}`;
      entry.expectedPixels = expectation.width
        * (expectation.height + LibraryThumbnailPresentationStamp.Height);
      entry.stampMatched = stampMatched;
      entry.contentReady = contentReady;
      entry.visibleSamples = sampled.visibleSamples;
      entry.luminanceRange = sampled.luminanceRange;
      pushEntry();
      if (stampMatched && contentReady) return image;
    } else {
      pushEntry();
    }
    if (Date.now() >= deadline) break;
  }
  console.warn('[LibraryThumbnail] Presentation capture never matched', {
    destroyed,
    budgetMs: presentationTimeoutMs,
    captureTimeoutMs,
    rect,
    expectation: {
      width: expectation.width,
      height: expectation.height,
      renderGeneration: expectation.renderGeneration,
      requireDivergentContent: expectation.requireDivergentContent === true,
      stampHeight: LibraryThumbnailPresentationStamp.Height,
    },
    attempts: timeline,
  });
  throw new LibraryThumbnailError(
    LibraryThumbnailFailureCode.PresentationTimeout,
    'Thumbnail presentation timed out',
  );
};
