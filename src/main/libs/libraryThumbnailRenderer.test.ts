import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type {
  LibraryThumbnailRenderRequest,
  LibraryThumbnailRenderResult,
} from '../../shared/library/thumbnail';
import {
  getLibraryThumbnailPresentationStampColor,
  LibraryThumbnailFailureCode,
  LibraryThumbnailPresentationStamp,
} from '../../shared/library/thumbnail';

type RenderResponseFactory = (
  request: LibraryThumbnailRenderRequest,
) => LibraryThumbnailRenderResult;

const electronMocks = vi.hoisted(() => {
  const renderResponses: RenderResponseFactory[] = [];
  const presentationFrames: Array<{
    crop: ReturnType<typeof vi.fn>;
    getSize: () => { width: number; height: number };
    isEmpty: () => boolean;
    toBitmap: () => Buffer;
    toPNG: () => Buffer;
  }> = [];
  const windows: Array<{
    destroy: ReturnType<typeof vi.fn>;
    isDestroyed: () => boolean;
    webContents: {
      capturePage: ReturnType<typeof vi.fn>;
      beginFrameSubscription: ReturnType<typeof vi.fn>;
      endFrameSubscription: ReturnType<typeof vi.fn>;
      executeJavaScript: ReturnType<typeof vi.fn>;
      invalidate: ReturnType<typeof vi.fn>;
      isDestroyed: () => boolean;
      on: ReturnType<typeof vi.fn>;
      removeListener: ReturnType<typeof vi.fn>;
      setFrameRate: ReturnType<typeof vi.fn>;
      setWindowOpenHandler: ReturnType<typeof vi.fn>;
    };
  }> = [];
  // Offscreen windows deliver their pixels through the `paint` event, so the
  // fake window routes `invalidate` through the registered handlers the way
  // Chromium does. Switching this off models a host whose compositor never
  // hands the frame over at all — the case the direct-capture fallback exists
  // for.
  const offscreenPaint = { enabled: true };

  const BrowserWindow = vi.fn(function FakeBrowserWindow() {
    let destroyed = false;
    const paintHandlers: Array<(event: unknown, dirty: unknown, image: unknown) => void> = [];
    const webContents = {
      beginFrameSubscription: vi.fn(),
      // The renderer polls captures until the frame carries the presentation
      // stamp of the current render generation, so each call hands out the next
      // queued frame the way a repaint would.
      capturePage: vi.fn(() => Promise.resolve(presentationFrames.shift())),
      endFrameSubscription: vi.fn(),
      executeJavaScript: vi.fn((script: string) => {
        if (script.includes('typeof window.renderLibraryThumbnail')) return Promise.resolve(true);
        const prefix = 'window.renderLibraryThumbnail(';
        const request = JSON.parse(script.slice(prefix.length, -1)) as LibraryThumbnailRenderRequest;
        const response = renderResponses.shift();
        if (!response) throw new Error('Missing mocked thumbnail response');
        return Promise.resolve(response(request));
      }),
      // An offscreen repaint pushes the next queued frame to the `paint`
      // listeners, which is what the renderer's OSR route waits on. Handing the
      // frame out synchronously keeps the tests deterministic; `offscreenPaint`
      // turns the delivery off to model a host that never composites the window,
      // which must fall through to the direct capture path.
      invalidate: vi.fn(() => {
        if (!offscreenPaint.enabled) return;
        const frame = presentationFrames.shift();
        if (!frame) return;
        for (const handler of [...paintHandlers]) {
          handler({}, { x: 0, y: 0, width: 480, height: 270 }, frame);
        }
      }),
      isDestroyed: () => destroyed,
      on: vi.fn((event: string, handler: unknown) => {
        if (event === 'paint') {
          paintHandlers.push(handler as (event: unknown, dirty: unknown, image: unknown) => void);
        }
      }),
      removeListener: vi.fn((event: string, handler: unknown) => {
        if (event !== 'paint') return;
        const index = paintHandlers.indexOf(
          handler as (event: unknown, dirty: unknown, image: unknown) => void,
        );
        if (index >= 0) paintHandlers.splice(index, 1);
      }),
      // ensureWindow 建完窗口就设离屏推帧率（见 libraryThumbnailRenderer.ts 里
      // offscreen:true 那段），mock 少这一个方法会让每次渲染都抛
      // 「setFrameRate is not a function」并被包装成 renderer_failed。
      setFrameRate: vi.fn(),
      setWindowOpenHandler: vi.fn(),
    };
    const instance = {
      destroy: vi.fn(() => { destroyed = true; }),
      getContentSize: () => [480, 270],
      isDestroyed: () => destroyed,
      loadFile: vi.fn(() => Promise.resolve()),
      loadURL: vi.fn(() => Promise.resolve()),
      on: vi.fn(),
      // 93814a539e 起渲染窗用 opacity 0 + 忽略鼠标事件兜底 macOS 窗口服务器
      // 拽回可见区域的问题（capturePage 读的是窗口自身帧缓冲，不受影响）。
      setIgnoreMouseEvents: vi.fn(),
      setOpacity: vi.fn(),
      setContentSize: vi.fn(),
      setMenu: vi.fn(),
      setSkipTaskbar: vi.fn(),
      webContents,
    };
    windows.push(instance);
    return instance;
  });

  return { BrowserWindow, offscreenPaint, presentationFrames, renderResponses, windows };
});

vi.mock('electron', () => ({ BrowserWindow: electronMocks.BrowserWindow }));

import { LibraryThumbnailRenderer } from './libraryThumbnailRenderer';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01,
]);

let testDirectory: string;
let renderer: LibraryThumbnailRenderer | undefined;

beforeEach(async () => {
  electronMocks.renderResponses.length = 0;
  electronMocks.presentationFrames.length = 0;
  electronMocks.windows.length = 0;
  electronMocks.offscreenPaint.enabled = true;
  electronMocks.BrowserWindow.mockClear();
  testDirectory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'library-thumbnail-renderer-'));
});

afterEach(async () => {
  renderer?.dispose();
  renderer = undefined;
  await fs.promises.rm(testDirectory, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const writeRasterFile = async (fileName = 'photo.png'): Promise<string> => {
  const filePath = path.join(testDirectory, fileName);
  await fs.promises.writeFile(filePath, Buffer.from('source-image'));
  return filePath;
};

const writeMarkdownFile = async (): Promise<string> => {
  const filePath = path.join(testDirectory, 'README.md');
  await fs.promises.writeFile(filePath, '# Current document');
  return filePath;
};

const writePptxFile = async (): Promise<string> => {
  const filePath = path.join(testDirectory, 'slides.pptx');
  await fs.promises.writeFile(filePath, Buffer.from('presentation'));
  return filePath;
};

const createFrame = (
  png: Buffer,
  contentBitmap = Buffer.alloc(480 * 270 * 4),
  renderGeneration = 1,
) => {
  const frameHeight = 270 + LibraryThumbnailPresentationStamp.Height;
  const frameBitmap = Buffer.alloc(480 * frameHeight * 4);
  contentBitmap.copy(frameBitmap, 0, 0, 480 * 270 * 4);
  const color = getLibraryThumbnailPresentationStampColor(renderGeneration);
  for (let y = 270; y < frameHeight; y += 1) {
    for (let x = 0; x < 480; x += 1) {
      frameBitmap.set([color.blue, color.green, color.red, 255], ((y * 480) + x) * 4);
    }
  }
  const croppedImage = {
    getSize: () => ({ width: 480, height: 270 }),
    isEmpty: () => false,
    toBitmap: () => contentBitmap,
    toPNG: () => png,
  };
  return {
    crop: vi.fn(() => croppedImage),
    getSize: () => ({ width: 480, height: frameHeight }),
    isEmpty: () => false,
    toBitmap: () => frameBitmap,
    toPNG: () => png,
  };
};

// Retina 主机上离屏 paint 帧的样子：位图是请求尺寸的 2 倍，而这张图是按 1x 位图
// 构造的 —— `getSize()` 报的是 960x544，不是 480x272。裁剪必须照帧自己报的尺寸
// 算，否则切走的是左上角那一象限（成图放大 2 倍、纸贴右缘溢出）。
const createScaledFrame = (
  png: Buffer,
  renderGeneration = 1,
  scale = 2,
) => {
  const frameWidth = 480 * scale;
  const frameHeight = (270 + LibraryThumbnailPresentationStamp.Height) * scale;
  const frameBitmap = Buffer.alloc(frameWidth * frameHeight * 4);
  const color = getLibraryThumbnailPresentationStampColor(renderGeneration);
  for (let y = 270 * scale; y < frameHeight; y += 1) {
    for (let x = 0; x < frameWidth; x += 1) {
      frameBitmap.set([color.blue, color.green, color.red, 255], ((y * frameWidth) + x) * 4);
    }
  }
  const croppedImage = {
    getSize: () => ({ width: 480, height: 270 }),
    isEmpty: () => false,
    toBitmap: () => Buffer.alloc(480 * 270 * 4),
    toPNG: () => png,
  };
  return {
    crop: vi.fn(() => croppedImage),
    getSize: () => ({ width: frameWidth, height: frameHeight }),
    isEmpty: () => false,
    toBitmap: () => frameBitmap,
    toPNG: () => png,
  };
};

const createVisibleBitmap = (): Buffer => {
  const bitmap = Buffer.alloc(480 * 270 * 4);
  const pixelCount = bitmap.length / 4;
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    const value = pixel < pixelCount / 10 ? 30 : 255;
    bitmap.set([value, value, value, 255], pixel * 4);
  }
  return bitmap;
};

const successfulDirectResponse = (
  request: LibraryThumbnailRenderRequest,
): LibraryThumbnailRenderResult => ({
  success: true,
  renderGeneration: request.renderGeneration,
  pngBase64: PNG_BYTES.toString('base64'),
  metrics: { renderDurationMs: 1 },
});

describe('LibraryThumbnailRenderer', () => {
  test('returns direct raster PNG output without capturing the shared window', async () => {
    electronMocks.renderResponses.push(successfulDirectResponse);
    renderer = new LibraryThumbnailRenderer({ productionHtmlPath: '/tmp/thumbnail.html' });

    const thumbnail = await renderer.render(await writeRasterFile(), { width: 480, height: 270 });

    expect(thumbnail).toEqual(PNG_BYTES);
    expect(electronMocks.windows).toHaveLength(1);
    expect(electronMocks.windows[0]?.webContents.capturePage).not.toHaveBeenCalled();
  });

  test('destroys the shared window and fully rerenders after a generation mismatch', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    electronMocks.renderResponses.push(
      request => ({
        success: true,
        renderGeneration: request.renderGeneration - 1,
        pngBase64: PNG_BYTES.toString('base64'),
        metrics: { renderDurationMs: 1 },
      }),
      successfulDirectResponse,
    );
    renderer = new LibraryThumbnailRenderer({ productionHtmlPath: '/tmp/thumbnail.html' });

    await expect(
      renderer.render(await writeRasterFile(), { width: 480, height: 270 }),
    ).resolves.toEqual(PNG_BYTES);

    expect(electronMocks.windows).toHaveLength(2);
    expect(electronMocks.windows[0]?.destroy).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(
      '[LibraryThumbnail] Retrying render in a fresh window',
      expect.objectContaining({ extension: '.png', attempt: 1 }),
    );
  });

  test('captures repeatedly until a frame carries the current generation stamp', async () => {
    const previousFramePng = Buffer.from('previous-frame');
    electronMocks.presentationFrames.push(
      createFrame(previousFramePng, undefined, 0),
      createFrame(PNG_BYTES, undefined, 1),
    );
    electronMocks.renderResponses.push(request => ({
      success: true,
      renderGeneration: request.renderGeneration,
      metrics: { renderDurationMs: 1 },
    }));
    renderer = new LibraryThumbnailRenderer({
      platform: 'win32',
      // The barrier waits before its first capture (the compositor commits the
      // rendered frame a beat after the renderer resolves), so the budget has to
      // cover that wait plus the frames the mocks hand out.
      presentationTimeoutMs: 1_000,
      productionHtmlPath: '/tmp/thumbnail.html',
    });

    await expect(
      renderer.render(await writeMarkdownFile(), { width: 480, height: 270 }),
    ).resolves.toEqual(PNG_BYTES);

    // 取帧首选离屏 paint 推帧：本 mock 的 invalidate() 会把队列里的下一帧派发
    // 给 paint 监听器。排队的两帧里第一帧是上一代（stamp 不匹配，重新
    // invalidate 要下一帧），第二帧才带上当前代 → invalidate 恰好 2 次，而
    // capturePage 那条降级路径一次都没走到。
    expect(electronMocks.windows[0]?.webContents.invalidate).toHaveBeenCalledTimes(2);
    expect(electronMocks.windows[0]?.webContents.capturePage).not.toHaveBeenCalled();
  });

  test('crops a 1:1 frame by the requested size', async () => {
    const frame = createFrame(PNG_BYTES, undefined, 1);
    electronMocks.presentationFrames.push(frame);
    electronMocks.renderResponses.push(request => ({
      success: true,
      renderGeneration: request.renderGeneration,
      metrics: { renderDurationMs: 1 },
    }));
    renderer = new LibraryThumbnailRenderer({
      presentationTimeoutMs: 1_000,
      productionHtmlPath: '/tmp/thumbnail.html',
    });

    await expect(
      renderer.render(await writeMarkdownFile(), { width: 480, height: 270 }),
    ).resolves.toEqual(PNG_BYTES);

    // 帧自家报的就是 480x272，切掉页底 2px 的 stamp = 与修复前逐字节一致。
    expect(frame.crop).toHaveBeenCalledWith({ x: 0, y: 0, width: 480, height: 270 });
  });

  test('crops a Retina frame by the frame size instead of the requested size', async () => {
    const frame = createScaledFrame(PNG_BYTES, 1);
    electronMocks.presentationFrames.push(frame);
    electronMocks.renderResponses.push(request => ({
      success: true,
      renderGeneration: request.renderGeneration,
      metrics: { renderDurationMs: 1 },
    }));
    renderer = new LibraryThumbnailRenderer({
      presentationTimeoutMs: 1_000,
      productionHtmlPath: '/tmp/thumbnail.html',
    });

    await expect(
      renderer.render(await writeMarkdownFile(), { width: 480, height: 270 }),
    ).resolves.toEqual(PNG_BYTES);

    // 960x544 的帧要切掉的是页底那条 4px 的 stamp（2px × 2 倍缩放）。按请求尺寸
    // 切 480x270 拿到的是左上角那一象限：成图放大 2 倍、纸贴右缘溢出。
    expect(frame.crop).toHaveBeenCalledWith({ x: 0, y: 0, width: 960, height: 540 });
  });

  test('rejects a blank Windows PPTX frame when the source first slide has content', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    electronMocks.presentationFrames.push(
      createFrame(Buffer.from('previous-frame'), undefined, 0),
      createFrame(Buffer.from('blank-frame'), undefined, 1),
      createFrame(Buffer.from('previous-frame'), undefined, 1),
      createFrame(PNG_BYTES, createVisibleBitmap(), 2),
    );
    electronMocks.renderResponses.push(
      request => ({
        success: true,
        renderGeneration: request.renderGeneration,
        metrics: {
          renderDurationMs: 1,
          slideCount: 8,
          sourceHasVisualContent: true,
          domHasVisualContent: true,
        },
      }),
      request => ({
        success: true,
        renderGeneration: request.renderGeneration,
        metrics: {
          renderDurationMs: 1,
          slideCount: 8,
          sourceHasVisualContent: true,
          domHasVisualContent: true,
        },
      }),
    );
    renderer = new LibraryThumbnailRenderer({
      platform: 'win32',
      // The barrier waits before its first capture (the compositor commits the
      // rendered frame a beat after the renderer resolves), so the budget has to
      // cover that wait plus the frames the mocks hand out.
      presentationTimeoutMs: 1_000,
      productionHtmlPath: '/tmp/thumbnail.html',
    });

    await expect(
      renderer.render(await writePptxFile(), { width: 480, height: 270 }),
    ).resolves.toEqual(PNG_BYTES);

    expect(electronMocks.windows).toHaveLength(2);
    expect(warning).toHaveBeenCalledWith(
      '[LibraryThumbnail] Retrying render in a fresh window',
      expect.objectContaining({
        failureCode: LibraryThumbnailFailureCode.CaptureBlank,
        failureStage: 'validation',
        slideCount: 8,
      }),
    );
  });

  test('preserves an intentionally blank PPTX first slide', async () => {
    const blankPng = Buffer.concat([PNG_BYTES.subarray(0, 8), Buffer.from([0x04])]);
    electronMocks.presentationFrames.push(
      createFrame(Buffer.from('previous-frame'), undefined, 0),
      createFrame(blankPng, undefined, 1),
    );
    electronMocks.renderResponses.push(request => ({
      success: true,
      renderGeneration: request.renderGeneration,
      metrics: {
        renderDurationMs: 1,
        slideCount: 3,
        sourceHasVisualContent: false,
        domHasVisualContent: false,
      },
    }));
    renderer = new LibraryThumbnailRenderer({
      platform: 'win32',
      // The barrier waits before its first capture (the compositor commits the
      // rendered frame a beat after the renderer resolves), so the budget has to
      // cover that wait plus the frames the mocks hand out.
      presentationTimeoutMs: 1_000,
      productionHtmlPath: '/tmp/thumbnail.html',
    });

    await expect(
      renderer.render(await writePptxFile(), { width: 480, height: 270 }),
    ).resolves.toEqual(blankPng);
  });

  test('rejects a blank Windows PPTX frame when only the rendered DOM confirms content', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    electronMocks.presentationFrames.push(
      createFrame(Buffer.from('previous-frame'), undefined, 0),
      createFrame(Buffer.from('blank-frame'), undefined, 1),
      createFrame(Buffer.from('previous-frame'), undefined, 1),
      createFrame(PNG_BYTES, createVisibleBitmap(), 2),
    );
    electronMocks.renderResponses.push(
      request => ({
        success: true,
        renderGeneration: request.renderGeneration,
        metrics: {
          renderDurationMs: 1,
          slideCount: 4,
          sourceHasVisualContent: false,
          domHasVisualContent: true,
        },
      }),
      request => ({
        success: true,
        renderGeneration: request.renderGeneration,
        metrics: {
          renderDurationMs: 1,
          slideCount: 4,
          sourceHasVisualContent: false,
          domHasVisualContent: true,
        },
      }),
    );
    renderer = new LibraryThumbnailRenderer({
      platform: 'win32',
      // The barrier waits before its first capture (the compositor commits the
      // rendered frame a beat after the renderer resolves), so the budget has to
      // cover that wait plus the frames the mocks hand out.
      presentationTimeoutMs: 1_000,
      productionHtmlPath: '/tmp/thumbnail.html',
    });

    await expect(
      renderer.render(await writePptxFile(), { width: 480, height: 270 }),
    ).resolves.toEqual(PNG_BYTES);

    expect(electronMocks.windows).toHaveLength(2);
    expect(warning).toHaveBeenCalledWith(
      '[LibraryThumbnail] Retrying render in a fresh window',
      expect.objectContaining({
        failureCode: LibraryThumbnailFailureCode.CaptureBlank,
        failureStage: 'validation',
      }),
    );
  });

  test('keeps alternating raster and document thumbnails bound to their own request', async () => {
    const documentPng = Buffer.concat([PNG_BYTES.subarray(0, 8), Buffer.from([0x02])]);
    const finalImagePng = Buffer.concat([PNG_BYTES.subarray(0, 8), Buffer.from([0x03])]);
    electronMocks.presentationFrames.push(
      createFrame(PNG_BYTES, undefined, 1),
      createFrame(documentPng, undefined, 2),
    );
    electronMocks.renderResponses.push(
      successfulDirectResponse,
      request => ({
        success: true,
        renderGeneration: request.renderGeneration,
        metrics: { renderDurationMs: 1 },
      }),
      request => ({
        success: true,
        renderGeneration: request.renderGeneration,
        pngBase64: finalImagePng.toString('base64'),
        metrics: { renderDurationMs: 1 },
      }),
    );
    renderer = new LibraryThumbnailRenderer({
      platform: 'win32',
      // The barrier waits before its first capture (the compositor commits the
      // rendered frame a beat after the renderer resolves), so the budget has to
      // cover that wait plus the frames the mocks hand out.
      presentationTimeoutMs: 1_000,
      productionHtmlPath: '/tmp/thumbnail.html',
    });

    const firstImage = await renderer.render(
      await writeRasterFile('first.png'),
      { width: 480, height: 270 },
    );
    const document = await renderer.render(
      await writeMarkdownFile(),
      { width: 480, height: 270 },
    );
    const finalImage = await renderer.render(
      await writeRasterFile('final.png'),
      { width: 480, height: 270 },
    );

    expect([firstImage, document, finalImage]).toEqual([
      PNG_BYTES,
      documentPng,
      finalImagePng,
    ]);
    expect(electronMocks.windows).toHaveLength(1);
    // 两次 raster 走 canvas 直出（pngBase64），中间的 markdown 走离屏推帧 ——
    // 三条请求各自绑定自己的帧，capturePage 那条降级路径一次都没走到。
    expect(electronMocks.windows[0]?.webContents.capturePage).not.toHaveBeenCalled();
  });

  test('falls back to the direct capture path when offscreen frames never arrive', async () => {
    // 模拟「合成器不给帧」的那台机器：离屏 paint 永不派发，取帧只能靠降级路径。
    electronMocks.offscreenPaint.enabled = false;
    electronMocks.presentationFrames.push(createFrame(PNG_BYTES, undefined, 1));
    electronMocks.renderResponses.push(request => ({
      success: true,
      renderGeneration: request.renderGeneration,
      metrics: { renderDurationMs: 1 },
    }));
    renderer = new LibraryThumbnailRenderer({
      platform: 'win32',
      // 离屏这条路要等超时才让位，预算给小一点，免得每条用例都白等。
      presentationTimeoutMs: 300,
      productionHtmlPath: '/tmp/thumbnail.html',
    });

    await expect(
      renderer.render(await writeMarkdownFile(), { width: 480, height: 270 }),
    ).resolves.toEqual(PNG_BYTES);

    expect(electronMocks.windows[0]?.webContents.capturePage).toHaveBeenCalledTimes(1);
    // 离屏窗口必须设推帧率，否则静态页面只会推首帧、重绘请求错过就再也拿不到帧。
    expect(electronMocks.windows[0]?.webContents.setFrameRate).toHaveBeenCalledWith(30);
  });
});
