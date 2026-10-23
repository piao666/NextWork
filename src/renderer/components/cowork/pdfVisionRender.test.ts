import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  PdfVisionMaxPages,
  PdfVisionMaxTotalBytes,
  PdfVisionRenderSize,
} from '../../../shared/library/thumbnail';
import { isPdfFilePath, renderPdfPagesForVision } from './pdfVisionRender';

/**
 * 这一组测试盯的是「PDF 必须整份读」这条口径的两道闸门与资源释放：
 * 页数超限、总体积超限都必须**整体拒绝**（而不是静默只带前几页 ——
 * 那正是客户反馈「多页文档只被读成一张图」的病根），且每页的 canvas
 * 渲完就释放（这个尺寸下一张 live canvas 就是几 MB）。
 *
 * 2026-10-23 起闸门阈值大幅放宽（10 页 → 200 页）：单轮装不下的部分不再拒绝上传，
 * 改由 pdfVisionBatching 切批 + 排队续发。所以这里既测「远超旧上限也照渲全部页」，
 * 也测新的防 OOM 闸门仍然整体拒绝。
 */
const pdfEnv = vi.hoisted(() => ({
  numPages: 2,
  pageWidth: 800,
  pageHeight: 1200,
  /** 每页的「解码后字节」。真实的 base64 估算在别处测，这里只驱动预算逻辑。 */
  decodedBytesPerPage: 1024,
  readResult: { success: true, dataUrl: 'data:application/pdf;base64,JVBERi0xLjQK' } as {
    success: boolean;
    dataUrl?: string;
  },
  documentError: null as Error | null,
  renderError: null as Error | null,
  renderedSizes: [] as Array<{ width: number; height: number }>,
  cleanedPages: 0,
}));

vi.mock('../../../shared/cowork/imageAttachments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../shared/cowork/imageAttachments')>()),
  estimateBase64DecodedBytes: () => pdfEnv.decodedBytesPerPage,
}));

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: () => ({
    promise: pdfEnv.documentError
      ? Promise.reject(pdfEnv.documentError)
      : Promise.resolve({
        numPages: pdfEnv.numPages,
        getPage: async () => ({
          getViewport: ({ scale }: { scale: number }) => ({
            width: pdfEnv.pageWidth * scale,
            height: pdfEnv.pageHeight * scale,
          }),
          // 真实的 page.render 是同步返回 { promise }，调用方 await 的是那个 promise。
          render: ({
            canvasContext,
          }: {
            canvasContext: { canvas: { width: number; height: number } };
          }) => {
            if (pdfEnv.renderError) return { promise: Promise.reject(pdfEnv.renderError) };
            pdfEnv.renderedSizes.push({
              width: canvasContext.canvas.width,
              height: canvasContext.canvas.height,
            });
            return { promise: Promise.resolve() };
          },
          cleanup: () => { pdfEnv.cleanedPages += 1; },
        }),
        destroy: async () => undefined,
      }),
  }),
}));

// cMap/standard-font 的 URL 依赖 window.location，node 测试环境没有等价物。
vi.mock('../../utils/pdfjsAssets', () => ({
  getPdfJsWorkerSrc: () => 'mock/pdf.worker.mjs',
  getPdfJsDocumentOptions: () => ({
    cMapUrl: 'mock/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: 'mock/standard_fonts/',
    disableFontFace: false,
    useSystemFonts: true,
  }),
}));

interface StubCanvas {
  width: number;
  height: number;
}

/** 建一个假 canvas，并把每个实例留档，供断言「渲完是否被释放」。 */
function stubCanvasEnvironment(): StubCanvas[] {
  const canvases: StubCanvas[] = [];
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = {
        width: 0,
        height: 0,
        getContext() {
          return { canvas, fillStyle: '', fillRect: () => undefined };
        },
        toDataURL: () => 'data:image/png;base64,AAAA',
      };
      canvases.push(canvas);
      return canvas;
    },
  });
  return canvases;
}

describe('renderPdfPagesForVision', () => {
  beforeEach(() => {
    pdfEnv.numPages = 2;
    pdfEnv.pageWidth = 800;
    pdfEnv.pageHeight = 1200;
    pdfEnv.decodedBytesPerPage = 1024;
    pdfEnv.readResult = { success: true, dataUrl: 'data:application/pdf;base64,JVBERi0xLjQK' };
    pdfEnv.documentError = null;
    pdfEnv.renderError = null;
    pdfEnv.renderedSizes.length = 0;
    pdfEnv.cleanedPages = 0;
    vi.stubGlobal('window', {
      electron: { dialog: { readFileAsDataUrl: async () => pdfEnv.readResult } },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('renders every page at the vision size and releases each canvas', async () => {
    const canvases = stubCanvasEnvironment();
    pdfEnv.numPages = 3;

    const result = await renderPdfPagesForVision('C:/docs/需求说明.pdf');

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.pageCount).toBe(3);
    expect(result.dataUrls).toHaveLength(3);
    expect(result.dataUrls.every(url => url.startsWith('data:image/png'))).toBe(true);
    expect(pdfEnv.renderedSizes).toEqual([
      PdfVisionRenderSize,
      PdfVisionRenderSize,
      PdfVisionRenderSize,
    ]);
    // 逐页释放：留到 GC 会顶爆渲染进程。
    expect(canvases).toHaveLength(3);
    expect(canvases.every(canvas => canvas.width === 0 && canvas.height === 0)).toBe(true);
    expect(pdfEnv.cleanedPages).toBe(3);
  });

  test('renders a document well past the old 10-page limit in full', async () => {
    // 回归：2026-10-23 之前 11 页就被拒（用户报「这份文档压根读不了」）。
    const canvases = stubCanvasEnvironment();
    pdfEnv.numPages = 25;

    const result = await renderPdfPagesForVision('C:/docs/年度报告.pdf');

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.pageCount).toBe(25);
    expect(result.dataUrls).toHaveLength(25);
    expect(canvases).toHaveLength(25);
    expect(canvases.every(canvas => canvas.width === 0 && canvas.height === 0)).toBe(true);
  });

  test('refuses a pdf that is over the page limit without rendering anything', async () => {
    const canvases = stubCanvasEnvironment();
    pdfEnv.numPages = PdfVisionMaxPages + 1;

    const result = await renderPdfPagesForVision('C:/docs/大文档.pdf');

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.failure.reason).toBe('too_many_pages');
    expect(result.failure.pageCount).toBe(PdfVisionMaxPages + 1);
    expect(canvases).toHaveLength(0);
  });

  test('refuses a pdf whose pages blow the total byte budget mid-way', async () => {
    stubCanvasEnvironment();
    pdfEnv.numPages = 4;
    // 每页占预算一半：第 3 页时越线，整体失败而不是只带前两页。
    pdfEnv.decodedBytesPerPage = Math.ceil(PdfVisionMaxTotalBytes / 2) + 1;

    const result = await renderPdfPagesForVision('C:/docs/扫描件.pdf');

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.failure.reason).toBe('too_large');
    expect(result.failure.pageCount).toBe(4);
  });

  test('reports read_failed when the source cannot be read', async () => {
    stubCanvasEnvironment();
    pdfEnv.readResult = { success: false };

    const result = await renderPdfPagesForVision('C:/docs/missing.pdf');

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.failure.reason).toBe('read_failed');
  });

  test('reports invalid_pdf when pdfjs cannot open the bytes', async () => {
    stubCanvasEnvironment();
    pdfEnv.documentError = new Error('Invalid PDF structure');

    const result = await renderPdfPagesForVision('C:/docs/broken.pdf');

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.failure.reason).toBe('invalid_pdf');
  });

  test('reports render_failed when a page throws', async () => {
    stubCanvasEnvironment();
    pdfEnv.renderError = new Error('canvas is gone');

    const result = await renderPdfPagesForVision('C:/docs/odd.pdf');

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.failure.reason).toBe('render_failed');
  });
});

describe('isPdfFilePath', () => {
  test('matches the .pdf extension case-insensitively only', () => {
    expect(isPdfFilePath('C:/docs/需求.PDF')).toBe(true);
    expect(isPdfFilePath('C:/docs/需求.pdf')).toBe(true);
    expect(isPdfFilePath('C:/docs/需求.pdfx')).toBe(false);
    expect(isPdfFilePath('C:/docs/需求.png')).toBe(false);
    expect(isPdfFilePath('')).toBe(false);
  });
});