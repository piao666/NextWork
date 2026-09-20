import type { NativeImage, Rectangle } from 'electron';

import { LibraryThumbnailVisualThreshold } from './libraryThumbnailValidation';
import {
  getLibraryThumbnailPresentationStampColor,
  LibraryThumbnailError,
  LibraryThumbnailFailureCode,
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
