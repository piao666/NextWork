import type { NativeImage, Rectangle } from 'electron';
import { describe, expect, test, vi } from 'vitest';

import {
  getLibraryThumbnailPresentationStampColor,
  LibraryThumbnailFailureCode,
  LibraryThumbnailPresentationStamp,
} from '../../shared/library/thumbnail';
import {
  captureCommittedThumbnailPresentation,
  hasDivergentThumbnailContent,
  hasLibraryThumbnailPresentationStamp,
  waitForCommittedThumbnailPresentation,
} from './libraryThumbnailPresentation';

const createWebContents = (frames: NativeImage[]) => {
  let callback: ((image: NativeImage, dirtyRect: Rectangle) => void) | undefined;
  const endFrameSubscription = vi.fn();
  const invalidate = vi.fn(() => {
    const image = frames.shift();
    if (image) {
      queueMicrotask(() => callback?.(image, {
        x: 0,
        y: 0,
        width: 480,
        height: 270,
      }));
    }
  });
  return {
    beginFrameSubscription: vi.fn((
      _onlyDirty: boolean,
      nextCallback: (image: NativeImage, dirtyRect: Rectangle) => void,
    ) => {
      callback = nextCallback;
    }),
    endFrameSubscription,
    invalidate,
    isDestroyed: () => false,
  };
};

const createStampedImage = (
  renderGeneration: number,
  scale = 1,
  reportPhysicalSize = false,
): NativeImage => {
  const width = 480;
  const height = 270 + LibraryThumbnailPresentationStamp.Height;
  const bitmapWidth = Math.round(width * scale);
  const bitmapHeight = Math.round(height * scale);
  const stampStartY = Math.round(270 * scale);
  const bitmap = Buffer.alloc(bitmapWidth * bitmapHeight * 4);
  const color = getLibraryThumbnailPresentationStampColor(renderGeneration);
  for (let y = stampStartY; y < bitmapHeight; y += 1) {
    for (let x = 0; x < bitmapWidth; x += 1) {
      bitmap.set(
        [color.blue, color.green, color.red, 255],
        ((y * bitmapWidth) + x) * 4,
      );
    }
  }
  return {
    getSize: () => reportPhysicalSize
      ? { width: bitmapWidth, height: bitmapHeight }
      : { width, height },
    toBitmap: () => bitmap,
  } as unknown as NativeImage;
};

/**
 * Mirrors a stamped frame whose sandboxed iframe has already rasterized:
 * an opaque dark page fill plus a light block (i.e. luminance variance in the
 * content region, above the stamp bar).
 */
const createStampedContentImage = (renderGeneration: number): NativeImage => {
  const stamped = createStampedImage(renderGeneration);
  const bitmap = stamped.toBitmap();
  const bitmapWidth = 480;
  for (let y = 0; y < 270; y += 1) {
    for (let x = 0; x < bitmapWidth; x += 1) {
      const offset = ((y * bitmapWidth) + x) * 4;
      bitmap.set([15, 7, 5, 255], offset);
    }
  }
  for (let y = 10; y < 40; y += 1) {
    for (let x = 10; x < 120; x += 1) {
      const offset = ((y * bitmapWidth) + x) * 4;
      bitmap.set([244, 240, 240, 255], offset);
    }
  }
  return stamped;
};

/** A stamped frame with an opaque but uniform (blank) content fill. */
const createStampedBlankImage = (renderGeneration: number): NativeImage => {
  const stamped = createStampedImage(renderGeneration);
  const bitmap = stamped.toBitmap();
  const bitmapWidth = 480;
  for (let y = 0; y < 270; y += 1) {
    for (let x = 0; x < bitmapWidth; x += 1) {
      const offset = ((y * bitmapWidth) + x) * 4;
      bitmap.set([15, 7, 5, 255], offset);
    }
  }
  return stamped;
};

describe('library thumbnail presentation barrier', () => {
  test('ignores the first frame and returns the frame committed after a second repaint', async () => {
    const firstFrame = { frame: 'previous' } as unknown as NativeImage;
    const committedFrame = { frame: 'current' } as unknown as NativeImage;
    const webContents = createWebContents([firstFrame, committedFrame]);

    await expect(waitForCommittedThumbnailPresentation(webContents, 50)).resolves.toBe(
      committedFrame,
    );

    expect(webContents.beginFrameSubscription).toHaveBeenCalledWith(false, expect.any(Function));
    expect(webContents.invalidate).toHaveBeenCalledTimes(2);
    expect(webContents.endFrameSubscription).toHaveBeenCalledTimes(1);
  });

  test('ends the frame subscription when presentation times out', async () => {
    const webContents = createWebContents([]);

    const presentation = waitForCommittedThumbnailPresentation(webContents, 5);
    await expect(presentation).rejects.toThrow('Thumbnail presentation timed out');
    await expect(presentation).rejects.toMatchObject({
      code: LibraryThumbnailFailureCode.PresentationTimeout,
    });

    expect(webContents.endFrameSubscription).toHaveBeenCalledTimes(1);
  });

  test('waits until the frame carries the current render generation stamp', async () => {
    const previousFrame = createStampedImage(41);
    const committedFrame = createStampedImage(42);
    const expectation = { width: 480, height: 270, renderGeneration: 42 };
    const webContents = createWebContents([previousFrame, committedFrame]);

    expect(hasLibraryThumbnailPresentationStamp(previousFrame, expectation)).toBe(false);
    expect(hasLibraryThumbnailPresentationStamp(committedFrame, expectation)).toBe(true);
    await expect(
      waitForCommittedThumbnailPresentation(webContents, 50, expectation),
    ).resolves.toBe(committedFrame);
    expect(webContents.invalidate).toHaveBeenCalledTimes(2);
  });

  test.each([1, 1.25, 1.5])(
    'recognizes the current frame stamp at %sx display scale',
    scale => {
      const expectation = { width: 480, height: 270, renderGeneration: 9 };
      expect(hasLibraryThumbnailPresentationStamp(
        createStampedImage(9, scale),
        expectation,
      )).toBe(true);
      expect(hasLibraryThumbnailPresentationStamp(
        createStampedImage(8, scale),
        expectation,
      )).toBe(false);
    },
  );

  test('recognizes a scaled frame when NativeImage reports physical dimensions', () => {
    const expectation = { width: 480, height: 270, renderGeneration: 9 };
    expect(hasLibraryThumbnailPresentationStamp(
      createStampedImage(9, 1.25, true),
      expectation,
    )).toBe(true);
  });

  describe('divergent content barrier (HTML out-of-process iframe race)', () => {
    const expectation = {
      width: 480,
      height: 270,
      renderGeneration: 42,
      requireDivergentContent: true,
    };

    test('content region with luminance variance reads as divergent', () => {
      expect(hasDivergentThumbnailContent(
        createStampedContentImage(42).toBitmap(),
        expectation,
      )).toBe(true);
    });

    test('uniform blank fill (dark or light) is not divergent', () => {
      expect(hasDivergentThumbnailContent(
        createStampedBlankImage(42).toBitmap(),
        expectation,
      )).toBe(false);
      // The stock helper leaves the content region transparent — also blank.
      expect(hasDivergentThumbnailContent(
        createStampedImage(42).toBitmap(),
        expectation,
      )).toBe(false);
    });

    test('holds stamped frames until the iframe pixels actually land', async () => {
      // Frame 1: stamp + transparent content (iframe not rasterized yet).
      // Frame 2: stamp + uniform blank fill (parent composited the blank).
      // Frame 3: stamp + real page content — only this one may be returned.
      const preIframeFrame = createStampedImage(42);
      const blankFillFrame = createStampedBlankImage(42);
      const contentFrame = createStampedContentImage(42);
      const webContents = createWebContents([preIframeFrame, blankFillFrame, contentFrame]);

      await expect(
        waitForCommittedThumbnailPresentation(webContents, 50, expectation),
      ).resolves.toBe(contentFrame);
      expect(webContents.invalidate).toHaveBeenCalledTimes(3);
    });

    test('returns immediately once a stamped frame carries content', async () => {
      const contentFrame = createStampedContentImage(42);
      const webContents = createWebContents([contentFrame]);

      await expect(
        waitForCommittedThumbnailPresentation(webContents, 50, expectation),
      ).resolves.toBe(contentFrame);
    });

    test('times out (rather than caching a blank) when content never lands', async () => {
      const blankFillFrame = createStampedBlankImage(42);
      const webContents = createWebContents([blankFillFrame, blankFillFrame, blankFillFrame]);

      await expect(
        waitForCommittedThumbnailPresentation(webContents, 5, expectation),
      ).rejects.toMatchObject({
        code: LibraryThumbnailFailureCode.PresentationTimeout,
      });
    });
  });
});

describe('capture barrier (pixels polled straight from the compositor)', () => {
  const captureRect = { x: 0, y: 0, width: 480, height: 272 };

  const createCaptureWebContents = (frames: NativeImage[]) => ({
    // Frames from createStampedImage are bare objects shaped for the bitmap
    // checks; the capture barrier also asks whether the frame is empty.
    capturePage: vi.fn(async () => {
      const frame = frames.shift();
      return frame ? Object.assign(frame, { isEmpty: () => false }) : undefined;
    }),
    invalidate: vi.fn(),
    isDestroyed: () => false,
  });

  const generationExpectation = (renderGeneration: number) => ({
    width: 480,
    height: 270,
    renderGeneration,
  });

  test('keeps polling past a stale frame and returns the current generation', async () => {
    // The compositor still holds the previous generation's picture: exactly the
    // frame that used to be cached as a thumbnail of the wrong state.
    const staleFrame = createStampedImage(41);
    const committedFrame = createStampedImage(42);
    const webContents = createCaptureWebContents([staleFrame, committedFrame]);

    await expect(captureCommittedThumbnailPresentation(
      webContents,
      captureRect,
      2_000,
      500,
      generationExpectation(42),
    )).resolves.toBe(committedFrame);
    expect(webContents.capturePage).toHaveBeenCalledTimes(2);
  });

  test('never falls back to a stale frame — times out instead of caching a wrong picture', async () => {
    const staleFrame = createStampedImage(41);
    const webContents = createCaptureWebContents([
      staleFrame,
      staleFrame,
      staleFrame,
      staleFrame,
      staleFrame,
    ]);

    await expect(captureCommittedThumbnailPresentation(
      webContents,
      captureRect,
      200,
      500,
      generationExpectation(42),
    )).rejects.toMatchObject({
      code: LibraryThumbnailFailureCode.PresentationTimeout,
    });
  });

  test('waits before the first capture so a pending commit can land', async () => {
    const committedFrame = createStampedImage(7);
    const webContents = createCaptureWebContents([committedFrame]);
    const startedAt = Date.now();

    await expect(captureCommittedThumbnailPresentation(
      webContents,
      captureRect,
      2_000,
      500,
      generationExpectation(7),
    )).resolves.toBe(committedFrame);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(40);
  });
});
