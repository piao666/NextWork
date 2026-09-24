import { BrowserWindow, type NativeImage } from 'electron';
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
import { captureCommittedThumbnailPresentation } from './libraryThumbnailPresentation';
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
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const isRenderResult = (value: unknown): value is LibraryThumbnailRenderResult => (
  typeof value === 'object'
  && value !== null
  && typeof (value as LibraryThumbnailRenderResult).success === 'boolean'
);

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
    let image: NativeImage;
    // Every platform waits on direct captures: the compositor-pushed frame
    // path used to run on win32 only and delivered no stamped frame at all on
    // some Windows hosts (see captureCommittedThumbnailPresentation). HTML
    // still demands divergent content because its sandboxed srcdoc iframe can
    // composite after the stamp appears (observed as a ~1KB blank fill).
    const presentationExpectation = {
      width: size.width,
      height: size.height,
      renderGeneration,
      ...(extension === '.html' ? { requireDivergentContent: true } : {}),
    };
    try {
      image = await captureCommittedThumbnailPresentation(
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
      image = image.crop({
        x: 0,
        y: 0,
        width: size.width,
        height: size.height,
      });
    } catch (error) {
      throw withLibraryThumbnailErrorMetrics(
        error,
        LibraryThumbnailFailureCode.PresentationFailed,
        metrics ?? {},
      );
    }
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
      },
    });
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
    rendererWindow.webContents.on('render-process-gone', () => {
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
