import { BrowserWindow, type NativeImage, type Rectangle } from 'electron';
import fs from 'fs';
import path from 'path';

import {
  createLibraryThumbnailRenderRequest,
  getLibraryThumbnailFailureDetails,
  isLibraryDirectPngThumbnailExtension,
  isLibraryThumbnailFailureRetryable,
  LibraryThumbnailError,
  LibraryThumbnailFailureCode,
  type LibraryThumbnailFailureCodeType,
  LibraryThumbnailLimits,
  LibraryThumbnailPresentationStamp,
  type LibraryThumbnailRenderMetrics,
  type LibraryThumbnailRenderResult,
  withLibraryThumbnailErrorMetrics,
} from '../../shared/library/thumbnail';
import {
  captureCommittedThumbnailPresentation,
  hasDivergentThumbnailContent,
  hasLibraryThumbnailPresentationStamp,
  waitForCommittedThumbnailPresentation,
  type LibraryThumbnailPresentationExpectation,
} from './libraryThumbnailPresentation';
import { isLikelyBlankThumbnailBitmap } from './libraryThumbnailValidation';

interface ThumbnailSize {
  width: number;
  height: number;
}

interface LibraryThumbnailRendererOptions {
  developmentServerUrl?: string;
  productionHtmlPath: string;
  maxSourceBytes?: number;
  renderTimeoutMs?: number;
  captureTimeoutMs?: number;
  presentationTimeoutMs?: number;
  // Accepted-and-ignored: thumbnails are captured the same way on every
  // platform now. Kept so existing callers and tests can still pass it.
  platform?: NodeJS.Platform;
}

const LIBRARY_THUMBNAIL_PARTITION = 'library-thumbnail-renderer';
const SLOW_RENDER_THRESHOLD_MS = 4_000;
// Offscreen rendering only pushes a frame when the page changes unless a rate
// is set, and the capture waits for a stamped frame from the current render
// generation — so keep frames coming on a fixed cadence instead of depending on
// the repaint requests landing at the right moment.
const THUMBNAIL_OFFSCREEN_FRAME_RATE = 30;
// How many per-frame verdicts the offscreen route keeps for its timeout log.
// Enough to show the pattern (a stale generation repeating, a blank fill that
// never fills in) without letting a 30fps stream grow the list unbounded.
const OFFSCREEN_FRAME_LOG_LIMIT = 8;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const isRenderResult = (value: unknown): value is LibraryThumbnailRenderResult => (
  typeof value === 'object'
  && value !== null
  && typeof (value as LibraryThumbnailRenderResult).success === 'boolean'
);

/**
 * 从捕获帧里切出成图区域 —— 要切掉的只有页底那条 2px 的 presentation stamp。
 *
 * 这里**不能拿请求尺寸当裁剪矩形**。捕获帧的像素数不必等于请求尺寸：Retina
 * （DPR=2）主机上 offscreen 路线的 `paint` 帧是 Chromium 按 2 倍光栅化推过来的
 * 位图，而它自称 `getSize() = 960x544`（paint 帧按 1x 位图构造，不带 scaleFactor），
 * 于是按 480x270 去切，切到的是**左上角那一象限**：成图整体放大 2 倍、纸贴着右缘
 * 往右溢出。采集端所有判定（stamp 采样）都是按位图实际尺寸换算的
 * （见 resolveThumbnailBitmapGeometry），只有这一刀没换算，Intel Mac 上每张 docx
 * 缩略图因此都是这个形态（2026-10-21）。而另一条路线（capturePage）给回的图自带
 * scaleFactor，`crop()` 的矩形按 DIP 解释，按请求尺寸切反而是对的 —— 两条路线语义
 * 不同，只有「照帧自己报的尺寸切」在两边都成立。
 *
 * 宽度取整帧宽度、高度按帧宽与请求宽的比例折算，所以矩形永远不会越过帧边界；
 * 1:1 主机上算出来仍是 480x270，与修复前逐字节一致。
 */
const resolveCapturedContentRect = (
  frame: Pick<NativeImage, 'getSize'>,
  size: ThumbnailSize,
): Rectangle => {
  const frameSize = frame.getSize();
  const frameScale = size.width > 0 ? frameSize.width / size.width : 1;
  return {
    x: 0,
    y: 0,
    width: frameSize.width,
    height: Math.max(1, Math.min(frameSize.height, Math.round(size.height * frameScale))),
  };
};

export class LibraryThumbnailRenderer {
  private readonly developmentServerUrl?: string;
  private readonly productionHtmlPath: string;
  private readonly maxSourceBytes: number;
  private readonly renderTimeoutMs: number;
  private readonly captureTimeoutMs: number;
  private readonly presentationTimeoutMs: number;
  private window?: BrowserWindow;
  private renderGeneration = 0;

  constructor(options: LibraryThumbnailRendererOptions) {
    this.developmentServerUrl = options.developmentServerUrl;
    this.productionHtmlPath = options.productionHtmlPath;
    this.maxSourceBytes = options.maxSourceBytes ?? LibraryThumbnailLimits.MaxSourceBytes;
    this.renderTimeoutMs = options.renderTimeoutMs ?? LibraryThumbnailLimits.RenderTimeoutMs;
    this.captureTimeoutMs = options.captureTimeoutMs ?? LibraryThumbnailLimits.CaptureTimeoutMs;
    this.presentationTimeoutMs = options.presentationTimeoutMs
      ?? LibraryThumbnailLimits.PresentationTimeoutMs;
  }

  render(filePath: string, size: ThumbnailSize): Promise<Buffer> {
    return this.renderWithRecovery(filePath, size);
  }

  dispose(): void {
    this.destroyCurrentWindow();
  }

  private async renderWithRecovery(filePath: string, size: ThumbnailSize): Promise<Buffer> {
    let lastError: unknown;
    const extension = path.extname(filePath).toLowerCase();
    for (let attempt = 1; attempt <= LibraryThumbnailLimits.MaxRenderAttempts; attempt += 1) {
      try {
        return await this.renderNow(filePath, size);
      } catch (error) {
        lastError = error;
        this.destroyCurrentWindow();
        const failure = getLibraryThumbnailFailureDetails(
          error,
          LibraryThumbnailFailureCode.RendererFailed,
        );
        if (
          attempt < LibraryThumbnailLimits.MaxRenderAttempts
          && isLibraryThumbnailFailureRetryable(failure.code)
        ) {
          console.warn('[LibraryThumbnail] Retrying render in a fresh window', {
            extension,
            attempt,
            strategy: isLibraryDirectPngThumbnailExtension(extension)
              ? 'direct-canvas'
              : 'isolated-presentation',
            failureCode: failure.code,
            failureStage: failure.stage,
            sourceSizeBytes: failure.metrics?.sourceSizeBytes,
            slideCount: failure.metrics?.slideCount,
            imageCount: failure.metrics?.imageCount,
          });
          continue;
        }
        break;
      }
    }
    if (lastError instanceof Error) throw lastError;
    throw new LibraryThumbnailError(
      LibraryThumbnailFailureCode.RendererFailed,
      'Thumbnail rendering failed',
    );
  }

  private async renderNow(filePath: string, size: ThumbnailSize): Promise<Buffer> {
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(filePath);
    } catch (error) {
      throw new LibraryThumbnailError(
        LibraryThumbnailFailureCode.SourceReadFailed,
        error instanceof Error ? error.message : 'Thumbnail source could not be read',
      );
    }
    if (stat.size > this.maxSourceBytes) {
      throw new LibraryThumbnailError(
        LibraryThumbnailFailureCode.SourceTooLarge,
        'File is too large for thumbnail rendering',
        { sourceSizeBytes: stat.size },
      );
    }

    let content: Buffer;
    try {
      content = await fs.promises.readFile(filePath);
    } catch (error) {
      throw new LibraryThumbnailError(
        LibraryThumbnailFailureCode.SourceReadFailed,
        error instanceof Error ? error.message : 'Thumbnail source could not be read',
        { sourceSizeBytes: stat.size },
      );
    }
    this.renderGeneration += 1;
    const request = createLibraryThumbnailRenderRequest(
      path.basename(filePath),
      content.toString('base64'),
      size.width,
      size.height,
      this.renderGeneration,
    );
    if (!request) {
      throw new LibraryThumbnailError(
        LibraryThumbnailFailureCode.UnsupportedFormat,
        'Unsupported thumbnail format',
        { sourceSizeBytes: stat.size },
      );
    }

    let rendererWindow: BrowserWindow;
    try {
      rendererWindow = await this.ensureWindow(size);
    } catch (error) {
      throw withLibraryThumbnailErrorMetrics(
        error,
        LibraryThumbnailFailureCode.RendererFailed,
        { sourceSizeBytes: stat.size },
      );
    }
    const windowHeight = size.height + LibraryThumbnailPresentationStamp.Height;
    const [currentWidth, currentHeight] = rendererWindow.getContentSize();
    if (currentWidth !== size.width || currentHeight !== windowHeight) {
      rendererWindow.setContentSize(size.width, windowHeight, false);
    }

    const script = `window.renderLibraryThumbnail(${JSON.stringify(request)})`;
    let result: unknown;
    try {
      result = await this.withTimeout(
        rendererWindow.webContents.executeJavaScript(script, true),
        this.renderTimeoutMs,
        LibraryThumbnailFailureCode.RendererTimeout,
        'Thumbnail rendering timed out',
      );
    } catch (error) {
      throw withLibraryThumbnailErrorMetrics(
        error,
        LibraryThumbnailFailureCode.RendererFailed,
        { sourceSizeBytes: stat.size },
      );
    }
    if (!isRenderResult(result)) {
      throw new LibraryThumbnailError(
        LibraryThumbnailFailureCode.RendererResponseInvalid,
        'Invalid thumbnail renderer response',
        { sourceSizeBytes: stat.size },
      );
    }
    if (result.renderGeneration !== request.renderGeneration) {
      throw new LibraryThumbnailError(
        LibraryThumbnailFailureCode.RenderGenerationMismatch,
        'Thumbnail renderer generation mismatch',
        { sourceSizeBytes: stat.size, ...result.metrics },
      );
    }
    if (!result.success) {
      throw new LibraryThumbnailError(
        result.failureCode ?? LibraryThumbnailFailureCode.RendererFailed,
        result.error || 'Thumbnail rendering failed',
        { sourceSizeBytes: stat.size, ...result.metrics },
      );
    }
    const metrics: LibraryThumbnailRenderMetrics = {
      renderDurationMs: result.metrics?.renderDurationMs ?? 0,
      sourceSizeBytes: stat.size,
      ...result.metrics,
    };
    if (metrics.renderDurationMs >= SLOW_RENDER_THRESHOLD_MS) {
      console.warn('[LibraryThumbnail] Slow renderer completion', {
        extension: request.extension,
        renderGeneration: request.renderGeneration,
        strategy: result.pngBase64 ? 'direct-canvas' : 'isolated-presentation',
        renderDurationMs: metrics.renderDurationMs,
        sourceSizeBytes: metrics.sourceSizeBytes,
        slideCount: metrics.slideCount,
        imageCount: metrics.imageCount,
      });
    }

    if (result.pngBase64 !== undefined) {
      if (!isLibraryDirectPngThumbnailExtension(request.extension)) {
        throw new LibraryThumbnailError(
          LibraryThumbnailFailureCode.RendererResponseInvalid,
          'Unexpected direct thumbnail output',
          metrics,
        );
      }
      return this.decodeDirectPng(result.pngBase64, metrics);
    }

    return this.captureRenderedPage(
      rendererWindow,
      size,
      request.extension,
      request.renderGeneration,
      metrics,
    );
  }

  private async captureRenderedPage(
    rendererWindow: BrowserWindow,
    size: ThumbnailSize,
    extension: string,
    renderGeneration: number,
    metrics?: LibraryThumbnailRenderMetrics,
  ): Promise<Buffer> {
    const frame = await this.captureCommittedFrame(
      rendererWindow,
      size,
      extension,
      renderGeneration,
      metrics,
    );
    const image = frame.crop(resolveCapturedContentRect(frame, size));
    const capturedSize = image.getSize();
    if (image.isEmpty() || capturedSize.width <= 0 || capturedSize.height <= 0) {
      throw new LibraryThumbnailError(
        LibraryThumbnailFailureCode.CaptureEmpty,
        'Thumbnail capture is empty',
        metrics,
      );
    }
    const hasExpectedVisualContent = metrics?.sourceHasVisualContent === true
      || metrics?.domHasVisualContent === true
      || (
        metrics?.sourceHasVisualContent === undefined
        && metrics?.domHasVisualContent === undefined
        && metrics?.hasVisualContent === true
      );
    if (
      extension === '.pptx'
      && hasExpectedVisualContent
      && isLikelyBlankThumbnailBitmap(image.toBitmap())
    ) {
      throw new LibraryThumbnailError(
        LibraryThumbnailFailureCode.CaptureBlank,
        'Thumbnail capture is visually blank',
        metrics,
      );
    }
    const png = image.toPNG();
    if (png.length === 0) {
      throw new LibraryThumbnailError(
        LibraryThumbnailFailureCode.CaptureEmpty,
        'Thumbnail PNG is empty',
        metrics,
      );
    }
    return png;
  }

  /**
   * Asks the thumbnail window for the frame it has already committed.
   *
   * Offscreen rendering goes first. It is the only route that never asks the
   * window compositor for anything: Chromium rasterizes the page itself and
   * pushes the finished bitmap to `paint`. Every other route here waits on the
   * compositor in some form — `capturePage` reads a surface the compositor has
   * to produce, and the frame subscription waits for the compositor to schedule
   * a frame — so a host that refuses one refuses the other, which is exactly
   * what the reported machine does (it logs `Direct capture never saw a frame`
   * and then starves the frame-subscription fallback inside the same budget).
   *
   * Direct captures run next: the compositor-pushed frame path used to run on
   * win32 only and delivered no stamped frame at all on some Windows hosts (see
   * captureCommittedThumbnailPresentation). HTML still demands divergent content
   * because its sandboxed srcdoc iframe can composite after the stamp appears
   * (observed as a ~1KB blank fill).
   *
   * If that direct route burns its whole budget without ever seeing a stamped
   * frame, the compositor-pushed route gets one turn. These two are not
   * variants of the same request — one has the main process polling the window
   * for pixels, the other has the compositor pushing frames to a subscriber —
   * and a host that starves one does not necessarily starve the other. A
   * machine whose GPU compositor cannot create its shared context (the
   * `Failed to create shared context for virtualization` failure seen on
   * Intel + NVIDIA Optimus + a virtual display adapter) can feed `capturePage`
   * nothing but empty bitmaps while still pushing frames to subscribers.
   *
   * Only a presentation timeout reaches the next fallback. Every other failure,
   * and every acceptance condition on all routes, is left exactly as it was.
   */
  private async captureCommittedFrame(
    rendererWindow: BrowserWindow,
    size: ThumbnailSize,
    extension: string,
    renderGeneration: number,
    metrics?: LibraryThumbnailRenderMetrics,
  ): Promise<NativeImage> {
    const presentationExpectation: LibraryThumbnailPresentationExpectation = {
      width: size.width,
      height: size.height,
      renderGeneration,
      ...(extension === '.html' ? { requireDivergentContent: true } : {}),
    };
    // The routes this frame went through before whichever one served it, in
    // order. The success log names the winning route on its own; this is what
    // says why the earlier ones gave up and what they cost — the whole question
    // when a thumbnail stalls for seconds before it appears and the UI can only
    // show that it eventually did.
    const fallbacks: Array<Record<string, unknown>> = [];
    const startedAt = Date.now();
    const offscreenStartedAt = Date.now();
    try {
      const image = await this.waitForOffscreenFrame(
        rendererWindow,
        presentationExpectation,
        this.presentationTimeoutMs,
        extension,
      );
      this.logCaptureRoute('offscreen', startedAt, {
        extension,
        renderGeneration,
        size,
        frame: this.describeCapturedFrame(image, size),
        fallbacks,
        metrics,
      });
      return image;
    } catch (offscreenError) {
      const offscreenFailure = getLibraryThumbnailFailureDetails(
        offscreenError,
        LibraryThumbnailFailureCode.PresentationFailed,
      );
      if (offscreenFailure.code !== LibraryThumbnailFailureCode.PresentationTimeout) {
        throw withLibraryThumbnailErrorMetrics(
          offscreenError,
          LibraryThumbnailFailureCode.PresentationFailed,
          metrics ?? {},
        );
      }
      fallbacks.push({
        route: 'offscreen',
        reason: offscreenFailure.code,
        elapsedMs: Date.now() - offscreenStartedAt,
      });
      console.warn('[LibraryThumbnail] Offscreen capture never matched; trying the direct capture path', {
        extension,
        renderGeneration,
        sourceSizeBytes: metrics?.sourceSizeBytes,
        width: size.width,
        height: size.height,
        window: this.describeThumbnailWindow(rendererWindow),
      });
    }
    const directStartedAt = Date.now();
    try {
      const image = await captureCommittedThumbnailPresentation(
        rendererWindow.webContents,
        {
          x: 0,
          y: 0,
          width: size.width,
          height: size.height + LibraryThumbnailPresentationStamp.Height,
        },
        this.presentationTimeoutMs,
        this.captureTimeoutMs,
        presentationExpectation,
      );
      this.logCaptureRoute('direct-capture', startedAt, {
        extension,
        renderGeneration,
        size,
        frame: this.describeCapturedFrame(image, size),
        fallbacks,
        metrics,
      });
      return image;
    } catch (error) {
      const failure = getLibraryThumbnailFailureDetails(
        error,
        LibraryThumbnailFailureCode.PresentationFailed,
      );
      if (failure.code !== LibraryThumbnailFailureCode.PresentationTimeout) {
        throw withLibraryThumbnailErrorMetrics(
          error,
          LibraryThumbnailFailureCode.PresentationFailed,
          metrics ?? {},
        );
      }
      fallbacks.push({
        route: 'direct-capture',
        reason: failure.code,
        elapsedMs: Date.now() - directStartedAt,
      });
      console.warn('[LibraryThumbnail] Direct capture never saw a frame; trying the compositor frame path', {
        extension,
        renderGeneration,
        sourceSizeBytes: metrics?.sourceSizeBytes,
        width: size.width,
        height: size.height,
        window: this.describeThumbnailWindow(rendererWindow),
      });
      try {
        const image = await waitForCommittedThumbnailPresentation(
          rendererWindow.webContents,
          this.presentationTimeoutMs,
          presentationExpectation,
        );
        this.logCaptureRoute('compositor-frame', startedAt, {
          extension,
          renderGeneration,
          size,
          frame: this.describeCapturedFrame(image, size),
          fallbacks,
          metrics,
        });
        return image;
      } catch (fallbackError) {
        throw withLibraryThumbnailErrorMetrics(
          fallbackError,
          LibraryThumbnailFailureCode.PresentationFailed,
          metrics ?? {},
        );
      }
    }
  }

  /**
   * The offscreen route: frames arrive because Chromium drew them, not because
   * the window compositor did.
   *
   * The window this runs in is created with `offscreen: true` and is never
   * shown, so there is no visible surface for the compositor to skip. Frames
   * land on `paint` as finished bitmaps; a frame carrying an older render
   * generation's stamp is the wrong picture and is rejected the same way the
   * other routes reject it, with a repaint request standing in for the next
   * attempt. A host that never draws at all still ends in a presentation
   * timeout, which the caller turns into the next fallback.
   */
  private waitForOffscreenFrame(
    rendererWindow: BrowserWindow,
    expectation: LibraryThumbnailPresentationExpectation,
    timeoutMs: number,
    extension: string,
  ): Promise<NativeImage> {
    return new Promise<NativeImage>((resolve, reject) => {
      const webContents = rendererWindow.webContents;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let presentedFrameCount = 0;
      // Every frame this route was handed, kept for the timeout log below. An
      // empty array is the entire diagnosis on a host whose compositor never
      // drew the window: this route is not turning frames down, it is not being
      // given any. A populated array points at the acceptance test instead —
      // which is why both verdicts are recorded per frame rather than only the
      // number of frames seen.
      const frames: Array<Record<string, unknown>> = [];
      const finish = (error?: Error, image?: NativeImage): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        try {
          webContents.removeListener('paint', handlePaint);
        } catch {
          // The renderer can disappear while a frame is being delivered.
        }
        if (error) reject(error);
        else if (image) resolve(image);
        else reject(new LibraryThumbnailError(
          LibraryThumbnailFailureCode.PresentationFailed,
          'Offscreen thumbnail presentation did not provide a frame',
        ));
      };
      const handlePaint = (
        _event: unknown,
        _dirtyRect: unknown,
        image: NativeImage,
      ): void => {
        if (settled) return;
        presentedFrameCount += 1;
        if (image && !image.isEmpty()) {
          const bitmap = image.toBitmap();
          const stampMatched = hasLibraryThumbnailPresentationStamp(image, expectation);
          const contentReady = !expectation.requireDivergentContent
            || hasDivergentThumbnailContent(bitmap, expectation);
          if (frames.length < OFFSCREEN_FRAME_LOG_LIMIT) {
            frames.push({
              frame: presentedFrameCount,
              size: image.getSize(),
              stampMatched,
              contentReady,
            });
          }
          if (stampMatched && contentReady) {
            finish(undefined, image);
            return;
          }
        } else if (frames.length < OFFSCREEN_FRAME_LOG_LIMIT) {
          frames.push({ frame: presentedFrameCount, empty: true });
        }
        // Ask for the next frame rather than waiting on a compositor that may
        // never schedule one.
        try {
          webContents.invalidate();
        } catch (error) {
          finish(new LibraryThumbnailError(
            LibraryThumbnailFailureCode.PresentationFailed,
            error instanceof Error ? error.message : 'Thumbnail repaint failed',
          ));
        }
      };
      timer = setTimeout(() => {
        // The single log that answers "why is this thumbnail missing" without a
        // probe: `framesSeen: 0` means the host never composited the window at
        // all, while a populated `frames` array means it did and every frame was
        // turned down here — two hosts, two different fixes.
        console.warn('[LibraryThumbnail] Offscreen capture never matched', {
          extension,
          renderGeneration: expectation.renderGeneration,
          budgetMs: timeoutMs,
          framesSeen: presentedFrameCount,
          frames,
          window: this.describeThumbnailWindow(rendererWindow),
        });
        finish(new LibraryThumbnailError(
          LibraryThumbnailFailureCode.PresentationTimeout,
          'Offscreen thumbnail presentation timed out',
        ));
      }, timeoutMs);
      try {
        webContents.on('paint', handlePaint);
        webContents.invalidate();
      } catch (error) {
        finish(new LibraryThumbnailError(
          LibraryThumbnailFailureCode.PresentationFailed,
          error instanceof Error ? error.message : 'Offscreen thumbnail presentation failed',
        ));
      }
    });
  }

  /**
   * One line per completed capture, always, success included.
   *
   * The failure logs above only fire when a route gives up, so a host where the
   * thumbnail simply works produced no log at all — which left nothing to
   * compare a broken host against. `route` says which path won and `fallbacks`
   * says what the ones before it cost when they did not; together they turn
   * "the thumbnail took four seconds and then appeared" into a named cause.
   */
  private logCaptureRoute(
    route: 'offscreen' | 'direct-capture' | 'compositor-frame',
    startedAt: number,
    context: {
      extension: string;
      renderGeneration: number;
      size: ThumbnailSize;
      frame: Record<string, unknown>;
      fallbacks: Array<Record<string, unknown>>;
      metrics?: LibraryThumbnailRenderMetrics;
    },
  ): void {
    console.log('[LibraryThumbnail] Capture route resolved', {
      route,
      extension: context.extension,
      renderGeneration: context.renderGeneration,
      width: context.size.width,
      height: context.size.height,
      frame: context.frame,
      elapsedMs: Date.now() - startedAt,
      sourceSizeBytes: context.metrics?.sourceSizeBytes,
      fallbacks: context.fallbacks,
    });
  }

  /**
   * 这一帧到底是几位图像素 —— 捕获日志里最该有、却一直没有的那个数。
   *
   * 请求尺寸回答的是「要多大」，不回答「拿回来的是什么」。Retina 主机上
   * offscreen 路线给回的帧是 2 倍位图、capturePage 给回的是带 scaleFactor 的
   * 1 倍 DIP 图，两者在只打请求尺寸的日志里长得一模一样 —— 2026-10-21 那次
   * Intel Mac「docx 缩略图放大 2 倍、纸贴右缘」的排障，只能靠让用户把缩略图
   * 缓存打包回来逐张量像素才定位到，代价本可以只是一行日志。
   * `pixelScale` 是位图像素相对请求尺寸的倍数，>1 就说明这一帧的高清像素
   * 需要靠 resolveCapturedContentRect 才切得对。
   */
  private describeCapturedFrame(
    image: NativeImage,
    size: ThumbnailSize,
  ): Record<string, unknown> {
    const probe = (read: () => unknown): unknown => {
      try {
        return read();
      } catch (error) {
        return error instanceof Error ? `unavailable: ${error.message}` : 'unavailable';
      }
    };
    const frameSize = probe(() => image.getSize());
    const readable = typeof frameSize === 'object' && frameSize !== null
      && typeof (frameSize as { width?: unknown }).width === 'number'
      && typeof (frameSize as { height?: unknown }).height === 'number';
    if (!readable) return { size: frameSize };
    const width = (frameSize as { width: number }).width;
    const height = (frameSize as { height: number }).height;
    return {
      width,
      height,
      pixelScale: size.width > 0 ? Math.round((width / size.width) * 100) / 100 : null,
    };
  }

  /**
   * The window state the capture barrier cannot see.
   *
   * The barrier reports what it asked for and what came back, never whether the
   * window it asked was actually on screen. To a capture loop, a window parked
   * at -10000 with opacity 0 looks exactly the same whether the compositor
   * declined to draw it or `showInactive` never took effect at all — and every
   * field below is one of the things that decides whether a window gets
   * composited. Read defensively: a window torn down mid-capture throws from
   * most of these, and a throw here must not mask the failure being logged.
   */
  private describeThumbnailWindow(rendererWindow: BrowserWindow): Record<string, unknown> {
    const probe = (read: () => unknown): unknown => {
      try {
        return read();
      } catch (error) {
        return error instanceof Error ? `unavailable: ${error.message}` : 'unavailable';
      }
    };
    return {
      visible: probe(() => rendererWindow.isVisible()),
      minimized: probe(() => rendererWindow.isMinimized()),
      opacity: probe(() => rendererWindow.getOpacity()),
      position: probe(() => rendererWindow.getPosition()),
      bounds: probe(() => rendererWindow.getBounds()),
      contentSize: probe(() => rendererWindow.getContentSize()),
      destroyed: probe(() => rendererWindow.isDestroyed()),
      webContentsDestroyed: probe(() => rendererWindow.webContents.isDestroyed()),
    };
  }

  private decodeDirectPng(
    pngBase64: string,
    metrics: LibraryThumbnailRenderMetrics,
  ): Buffer {
    if (!pngBase64.trim()) {
      throw new LibraryThumbnailError(
        LibraryThumbnailFailureCode.DirectPngInvalid,
        'Direct thumbnail output is empty',
        metrics,
      );
    }
    const png = Buffer.from(pngBase64, 'base64');
    if (png.length <= PNG_SIGNATURE.length || !png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
      throw new LibraryThumbnailError(
        LibraryThumbnailFailureCode.DirectPngInvalid,
        'Direct thumbnail output is not a PNG',
        metrics,
      );
    }
    return png;
  }



  private async ensureWindow(size: ThumbnailSize): Promise<BrowserWindow> {
    if (this.window && !this.window.isDestroyed()) return this.window;

    const rendererWindow = new BrowserWindow({
      width: size.width,
      height: size.height + LibraryThumbnailPresentationStamp.Height,
      show: false,
      frame: false,
      transparent: false,
      backgroundColor: '#F5F6F8',
      paintWhenInitiallyHidden: true,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        partition: LIBRARY_THUMBNAIL_PARTITION,
        backgroundThrottling: false,
        devTools: false,
        spellcheck: false,
        enableWebSQL: false,
        disableDialogs: true,
        navigateOnDragDrop: false,
        // Offscreen rendering is what makes this window's pixels reachable on a
        // host whose compositor will not draw it: Chromium rasterizes the page
        // itself and pushes finished bitmaps to `paint`, so the capture never
        // has to wait on a compositor that has already refused every other
        // route. The window is still shown off-screen below, so the capturePage
        // routes keep behaving exactly as they did if this one comes back empty.
        offscreen: true,
      },
    });
    rendererWindow.webContents.setFrameRate(THUMBNAIL_OFFSCREEN_FRAME_RATE);
    rendererWindow.setMenu(null);
    rendererWindow.setSkipTaskbar(true);
    // macOS repositions an ordered-in window whose frame is fully outside the
    // visible frame back onto the active screen, so our -10000 off-screen
    // parking shows up as a small draggable frameless window (no close button,
    // devTools disabled). Keep it invisible no matter where the window server
    // puts it — capturePage reads the window's own frame buffer, so opacity 0
    // and ignored mouse events don't affect the captured pixels.
    rendererWindow.setOpacity(0);
    rendererWindow.setIgnoreMouseEvents(true, { forward: true });
    rendererWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    rendererWindow.webContents.on('will-navigate', event => {
      event.preventDefault();
    });
    rendererWindow.webContents.on('render-process-gone', (_event, details) => {
      // The window is torn down right here, so whatever capture is waiting on it
      // can only report a plain presentation timeout afterwards — the real
      // cause (crash / OOM / killed) is lost unless it is logged before that.
      console.warn('[LibraryThumbnail] Thumbnail renderer process gone', {
        reason: details.reason,
        exitCode: details.exitCode,
      });
      this.resetWindow(rendererWindow);
    });
    rendererWindow.on('closed', () => {
      if (this.window === rendererWindow) this.window = undefined;
    });

    // Keep the window compositing by placing it far off-screen instead of
    // hiding it — a hidden window never produces frames after the initial
    // paint, which makes both the renderer's requestAnimationFrame and our
    // capture page race against nothing. Only show it after a successful load,
    // so the first CompositedFrame comes after the page is usable.
    const showOffscreen = (): void => {
      try {
        rendererWindow.setPosition(-10000, -10000);
        rendererWindow.showInactive();
      } catch {
        // Best-effort; a hidden-but-painted window still works for one shot.
      }
    };

    try {
      if (this.developmentServerUrl) {
        const rendererUrl = new URL('/library-thumbnail.html', this.developmentServerUrl);
        await rendererWindow.loadURL(rendererUrl.href);
      } else {
        await rendererWindow.loadFile(this.productionHtmlPath);
      }
      const isReady = await rendererWindow.webContents.executeJavaScript(
        'typeof window.renderLibraryThumbnail === "function"',
        true,
      );
if (isReady !== true) {
        throw new LibraryThumbnailError(
          LibraryThumbnailFailureCode.RendererFailed,
          'Thumbnail renderer did not initialize',
        );
      }
      showOffscreen();
      this.window = rendererWindow;
      return rendererWindow;
    } catch (error) {
      rendererWindow.destroy();
      throw error;
    }
  }

  private resetWindow(rendererWindow: BrowserWindow): void {
    if (!rendererWindow.isDestroyed()) rendererWindow.destroy();
    if (this.window === rendererWindow) this.window = undefined;
  }

  private destroyCurrentWindow(): void {
    const rendererWindow = this.window;
    this.window = undefined;
    if (rendererWindow && !rendererWindow.isDestroyed()) rendererWindow.destroy();
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    failureCode: LibraryThumbnailFailureCodeType,
    message: string,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_resolve, reject) => {
          timer = setTimeout(() => reject(
            new LibraryThumbnailError(failureCode, message),
          ), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
