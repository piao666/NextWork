import DOMPurify from 'dompurify';

import { LibraryArtifactType } from '../../shared/library/constants';
import {
  getLibraryThumbnailFailureDetails,
  getLibraryThumbnailPresentationStampColor,
  LibraryThumbnailError,
  LibraryThumbnailFailureCode,
  LibraryThumbnailPresentationStamp,
  type LibraryThumbnailPresentationStampColor,
  type LibraryThumbnailRenderMetrics,
  type LibraryThumbnailRenderRequest,
  type LibraryThumbnailRenderResult,
  withLibraryThumbnailErrorMetrics,
} from '../../shared/library/thumbnail';
import {
  renderPptxFirstSlide,
  waitForPptxSlideLayout,
  waitForPptxSlideReady,
} from './pptxThumbnailRenderer';
import { calculateRasterThumbnailDrawRect } from './rasterThumbnailLayout';
import { getPdfJsDocumentOptions, getPdfJsWorkerSrc } from '../utils/pdfjsAssets';

declare global {
  interface Window {
    renderLibraryThumbnail: (
      request: LibraryThumbnailRenderRequest,
    ) => Promise<LibraryThumbnailRenderResult>;
  }
}

const root = document.getElementById('library-thumbnail-root');
if (!root) throw new Error('Missing thumbnail root');
const presentationStamp = document.createElement('div');
presentationStamp.id = 'library-thumbnail-presentation-stamp';
presentationStamp.setAttribute('aria-hidden', 'true');
document.body.appendChild(presentationStamp);

let activeCleanup: (() => void) | undefined;
const THUMBNAIL_SURFACE_COLOR = '#f5f6f8';
const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

/**
 * 已在产物入库范围内、但缩略图渲染器读不了的旧版二进制 Office 格式。
 * 显式报「不支持」而不是让渲染抛通用错误：调度器据此停止重试并回落到
 * 文件类型占位图（见 libraryThumbnailScheduler 对 UnsupportedFormat 的处理）。
 */
const UNSUPPORTED_THUMBNAIL_OFFICE_EXTENSIONS = new Set([
  '.doc', '.docm', '.dot', '.ppt', '.pptm', '.ppsx', '.xlsb',
]);
const TEXT_PREVIEW_MAX_BYTES = 256 * 1024;

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

const VIDEO_MIME_TYPES: Record<string, string> = {
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

const decodeBase64 = (value: string): Uint8Array => {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
};

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => (
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
);

const nextFrame = (): Promise<void> => new Promise(resolve => {
  let settled = false;
  const done = () => {
    if (settled) return;
    settled = true;
    resolve();
  };
  // rAF may never fire on a hidden thumbnail window (only the initial paint is
  // produced), so fall back to a timer to keep renders from stalling.
  requestAnimationFrame(done);
  window.setTimeout(done, 50);
});

const waitForStableLayout = async (): Promise<void> => {
  if (document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready,
      new Promise<void>(resolve => { window.setTimeout(resolve, 2_000); }),
    ]);
  }
  await nextFrame();
  await nextFrame();
};

const formatStampColor = (color: LibraryThumbnailPresentationStampColor): string => (
  `rgb(${color.red}, ${color.green}, ${color.blue})`
);

const configureDocument = (request: LibraryThumbnailRenderRequest): void => {
  const documentHeight = request.height + LibraryThumbnailPresentationStamp.Height;
  document.documentElement.style.width = `${request.width}px`;
  document.documentElement.style.height = `${documentHeight}px`;
  document.body.style.width = `${request.width}px`;
  document.body.style.height = `${documentHeight}px`;
  root.style.width = `${request.width}px`;
  root.style.height = `${request.height}px`;
  presentationStamp.style.top = `${request.height}px`;
  presentationStamp.style.width = `${request.width}px`;
  presentationStamp.style.height = `${LibraryThumbnailPresentationStamp.Height}px`;
  // 先涂「未就绪」色：本轮渲染在 fit（缩放 + 居中）完成之前一直是这个色，
  // 截图端只认 markPresentationReady 之后才换上的 gen 色，因此「fit 之前」
  // 那一帧（页面 1:1、贴左上、右边被裁）会被拒绝重取而不是被收下。
  presentationStamp.style.backgroundColor = formatStampColor(
    LibraryThumbnailPresentationStamp.PendingColor,
  );
};

/**
 * 本轮渲染真正画完（含 fit）之后把 stamp 换成 gen 色 —— 这是写给截图端的
 * 「可以收了」。颜色本身回答「这是第几轮」，换色这个动作才回答「这一轮画完
 * 没有」；两者合起来才能把「同一轮里早于 fit 的帧」排除掉。
 */
const markPresentationReady = (request: LibraryThumbnailRenderRequest): void => {
  presentationStamp.style.backgroundColor = formatStampColor(
    getLibraryThumbnailPresentationStampColor(request.renderGeneration),
  );
};

const resetRoot = (): void => {
  activeCleanup?.();
  activeCleanup = undefined;
  root.replaceChildren();
  root.removeAttribute('class');
  root.removeAttribute('style');
};

const encodeCanvasPng = (canvas: HTMLCanvasElement): string => {
  const dataUrl = canvas.toDataURL('image/png');
  if (!dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    throw new Error('Thumbnail PNG encoding failed');
  }
  return dataUrl.slice(PNG_DATA_URL_PREFIX.length);
};

const loadElement = (element: HTMLImageElement | HTMLVideoElement): Promise<void> => new Promise(
  (resolve, reject) => {
    const cleanup = () => {
      element.removeEventListener('load', handleLoad);
      element.removeEventListener('loadeddata', handleLoad);
      element.removeEventListener('error', handleError);
    };
    const handleLoad = () => {
      cleanup();
      resolve();
    };
    const handleError = () => {
      cleanup();
      reject(new Error('Media could not be decoded'));
    };
    element.addEventListener('load', handleLoad, { once: true });
    element.addEventListener('loadeddata', handleLoad, { once: true });
    element.addEventListener('error', handleError, { once: true });
  },
);

// Docx and pptx thumbnails are fitted by *measuring* the rendered element, and
// that measurement is what broke: getBoundingClientRect() still reports a 0x0
// (or mid-layout) box in the frames right after the document library mounts its
// pages, and a hidden thumbnail window never emits rAF — layout only advances on
// the timer fallback in nextFrame(). Fitting against that box produced
// thumbnails showing an unscaled corner of the page, so wait for a real,
// settled box instead of guessing once.
const ThumbnailLayoutSettle = {
  TimeoutMs: 1_500,
  TolerancePx: 0.5,
} as const;

const waitForMeasuredElement = async (
  element: HTMLElement,
): Promise<{ width: number; height: number }> => {
  const deadline = Date.now() + ThumbnailLayoutSettle.TimeoutMs;
  let previous: { width: number; height: number } | undefined;
  for (;;) {
    const bounds = element.getBoundingClientRect();
    const current = { width: bounds.width, height: bounds.height };
    const measurable = current.width > 0 && current.height > 0;
    if (
      measurable
      && previous
      && Math.abs(previous.width - current.width) <= ThumbnailLayoutSettle.TolerancePx
      && Math.abs(previous.height - current.height) <= ThumbnailLayoutSettle.TolerancePx
    ) {
      return current;
    }
    previous = measurable ? current : undefined;
    if (Date.now() >= deadline) {
      throw new Error('Thumbnail element layout did not settle');
    }
    await nextFrame();
  }
};

// docx 走另一套定标，因为它和幻灯片有两个不一样的地方：
//
//  1. docx-preview 给 section 设的是 pageSize 的 minHeight（A4 = 1123px）。
//     只写了半页的文档按整页缩放就被压成中间一条 —— 「内容没按文件的内容居中」。
//     所以 docx 传正文盒（section > article）进来当基准。
//  2. A4/Letter 是竖版，缩略图是 480x270 的横版，长宽比差 2.5 倍。按整张纸装下
//     时正文只占宽度一小半，左右各留一百多像素容器底色 —— 「左右有个灰色的背景」。
//
// 定标 = min(正文撑满高度所需, 正文不超出宽度所允许的)：正文等比缩到刚好装进
// 容器，整页可见、一字不裁。
//
// 竖版纸配横版容器必然留灰，这是刻意选的那一半。曾经改成按**页面宽度**定标来消灭
// 灰边（max(页面铺满宽度, ...)），代价是纵向裁掉六成正文 —— 缩略图只剩标题和开头
// 两段，比重度灰边更难认。宽度那点灰是更轻的一头。
// 正文装得下就垂直居中；装不下（浮点误差下的边缘情形）就贴顶显示文档开头。
const fitElement = async (
  element: HTMLElement,
  width: number,
  height: number,
  options: {
    padding?: number;
    contentBox?: { left: number; top: number; width: number; height: number } | null;
    fitContentBox?: boolean;
  } = {},
): Promise<void> => {
  const { padding = 12, contentBox, fitContentBox = false } = options;
  element.style.transform = 'none';
  element.style.transformOrigin = 'top left';
  const bounds = await waitForMeasuredElement(element);
  const pageWidth = bounds.width;
  const pageHeight = bounds.height;
  const availableWidth = Math.max(1, width - (padding * 2));
  const availableHeight = Math.max(1, height - (padding * 2));
  const hasContentBox = Boolean(contentBox && contentBox.width > 0 && contentBox.height > 0);
  const contentWidth = hasContentBox ? contentBox!.width : pageWidth;
  const contentHeight = hasContentBox ? contentBox!.height : pageHeight;
  const pageWidthScale = availableWidth / pageWidth;
  const contentHeightScale = availableHeight / contentHeight;
  const contentWidthLimit = availableWidth / contentWidth;
  const scale = fitContentBox
    ? Math.min(contentHeightScale, contentWidthLimit)
    : Math.min(pageWidthScale, availableHeight / pageHeight, 1);
  // 对齐算的是正文盒：装得下就居中，装不下就贴顶（显示文档开头），元素本身允许
  // 溢出容器 —— 纸的白底因此盖住容器底色。
  const contentTopInPage = (hasContentBox ? contentBox!.top : 0) * scale;
  const contentVisualHeight = contentHeight * scale;
  element.style.position = 'absolute';
  element.style.left = `${padding + ((availableWidth - (pageWidth * scale)) / 2)}px`;
  element.style.top = `${
    contentVisualHeight >= availableHeight
      ? padding - contentTopInPage
      : padding + ((availableHeight - contentVisualHeight) / 2) - contentTopInPage
  }px`;
  element.style.margin = '0';
  element.style.transform = `scale(${scale})`;
};

// docx-preview 把每一节的内容挂成 section > article，页眉页脚是 section 的另外
// 几个子节点，所以 article 的盒正好是「文件的内容」——正文区域的实际范围。
// 内容太少时不拿它当基准：按两三行的高度缩放会把纸放大到 1:1 只剩左上角一块。
const DocxContentBoxMinHeightPx = 120;

const resolveDocxContentBox = (
  page: HTMLElement,
): { left: number; top: number; width: number; height: number } | null => {
  const pageBox = page.getBoundingClientRect();
  if (pageBox.width <= 0 || pageBox.height <= 0) return null;
  const articles = Array.from(page.querySelectorAll<HTMLElement>(':scope > article'));
  if (articles.length === 0) return null;
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const article of articles) {
    const bounds = article.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) continue;
    left = Math.min(left, bounds.left - pageBox.left);
    top = Math.min(top, bounds.top - pageBox.top);
    right = Math.max(right, bounds.right - pageBox.left);
    bottom = Math.max(bottom, bounds.bottom - pageBox.top);
  }
  const box = { left, top, width: right - left, height: bottom - top };
  if (!Number.isFinite(box.left) || box.width <= 0 || box.height < DocxContentBoxMinHeightPx) {
    return null;
  }
  return box;
};

const renderImageBytesToPng = async (
  request: LibraryThumbnailRenderRequest,
  bytes: Uint8Array,
  mimeType = IMAGE_MIME_TYPES[request.extension] || 'application/octet-stream',
): Promise<string> => {
  const blob = new Blob([toArrayBuffer(bytes)], {
    type: mimeType,
  });
  const objectUrl = URL.createObjectURL(blob);
  const image = new Image();
  image.alt = '';
image.decoding = 'async';
  activeCleanup = () => URL.revokeObjectURL(objectUrl);
  const loaded = loadElement(image);
  image.src = objectUrl;
  await loaded;
  await image.decode();

  const canvas = document.createElement('canvas');
  canvas.width = request.width;
  canvas.height = request.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Raster thumbnail canvas is unavailable');
  const drawRect = calculateRasterThumbnailDrawRect(
    image.naturalWidth,
    image.naturalHeight,
    request.width,
    request.height,
  );
  context.fillStyle = THUMBNAIL_SURFACE_COLOR;
  context.fillRect(0, 0, request.width, request.height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, drawRect.x, drawRect.y, drawRect.width, drawRect.height);
  root.appendChild(canvas);
  return encodeCanvasPng(canvas);
};

const renderVideo = async (
  request: LibraryThumbnailRenderRequest,
  bytes: Uint8Array,
): Promise<string> => {
  const blob = new Blob([toArrayBuffer(bytes)], {
    type: VIDEO_MIME_TYPES[request.extension] || 'application/octet-stream',
  });
  const objectUrl = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  activeCleanup = () => URL.revokeObjectURL(objectUrl);
  const loaded = loadElement(video);
  video.src = objectUrl;
  await loaded;

  const targetTime = Number.isFinite(video.duration) && video.duration > 0
    ? Math.min(Math.max(video.duration * 0.1, 0.1), 1)
    : 0;
  if (targetTime > 0) {
    await new Promise<void>(resolve => {
      const timer = window.setTimeout(resolve, 1_500);
      video.addEventListener('seeked', () => {
        window.clearTimeout(timer);
        resolve();
      }, { once: true });
      video.currentTime = targetTime;
    });
  }

  const canvas = document.createElement('canvas');
  canvas.width = request.width;
  canvas.height = request.height;
  const context = canvas.getContext('2d');
  if (!context || video.videoWidth <= 0 || video.videoHeight <= 0) {
    throw new Error('Video frame is unavailable');
  }
  context.fillStyle = '#111318';
  context.fillRect(0, 0, request.width, request.height);
  const scale = Math.min(request.width / video.videoWidth, request.height / video.videoHeight);
  const drawWidth = video.videoWidth * scale;
  const drawHeight = video.videoHeight * scale;
  context.drawImage(
    video,
    (request.width - drawWidth) / 2,
    (request.height - drawHeight) / 2,
    drawWidth,
    drawHeight,
  );
  root.appendChild(canvas);
  return encodeCanvasPng(canvas);
};

const renderPdf = async (
  request: LibraryThumbnailRenderRequest,
  bytes: Uint8Array,
): Promise<string> => {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = getPdfJsWorkerSrc();
  const loadingTask = pdfjs.getDocument({
    data: bytes,
    // 必须带上 cmaps/standard_fonts：缺少时中文 CID 字体 PDF 会渲染成
    // 「只有表格线、没有文字」。
    ...getPdfJsDocumentOptions(),
  });
  const pdf = await loadingTask.promise;
  activeCleanup = () => {
    void pdf.destroy();
  };
  const page = await pdf.getPage(1);
  const initialViewport = page.getViewport({ scale: 1 });
  const padding = 10;
  const scale = Math.min(
    (request.width - (padding * 2)) / initialViewport.width,
    (request.height - (padding * 2)) / initialViewport.height,
  );
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = request.width;
  canvas.height = request.height;
  canvas.style.width = `${request.width}px`;
  canvas.style.height = `${request.height}px`;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('PDF canvas is unavailable');
  context.fillStyle = THUMBNAIL_SURFACE_COLOR;
  context.fillRect(0, 0, canvas.width, canvas.height);
  const left = (request.width - viewport.width) / 2;
  const top = (request.height - viewport.height) / 2;
  root.appendChild(canvas);
  await page.render({
    canvasContext: context,
    viewport,
    transform: [1, 0, 0, 1, left, top],
  }).promise;
  return encodeCanvasPng(canvas);
};

const renderDocx = async (
  request: LibraryThumbnailRenderRequest,
  bytes: Uint8Array,
): Promise<void> => {
  const { renderAsync } = await import('docx-preview');
  root.className = 'thumbnail-document-root';
  await renderAsync(toArrayBuffer(bytes), root, undefined, {
    className: 'thumbnail-docx',
    inWrapper: true,
    breakPages: true,
    ignoreLastRenderedPageBreak: false,
    renderHeaders: true,
    renderFooters: true,
  });
  await waitForStableLayout();
  const page = resolveDocumentPageElement();
  if (!page) throw new Error('DOCX page is unavailable');
  // 内容盒和 section 必须量在同一帧上：section 刚挂上时还报 0x0，先等它稳定，
  // 否则量到的是上一帧的正文高度。
  await waitForMeasuredElement(page);
  await fitElement(page, request.width, request.height, {
    padding: 8,
    contentBox: resolveDocxContentBox(page),
    fitContentBox: true,
  });
};

// docx-preview mounts its stylesheet as a preceding child of the wrapper, so
// falling back to a blind firstElementChild could hand fitElement a <style>
// node: it never reports a box, and the old fitter responded by leaving the
// page unscaled — the thumbnail then showed the top-left corner at 100%.
const NON_CONTENT_TAGS = ['STYLE', 'LINK', 'SCRIPT', 'TEMPLATE', 'META', 'BASE'];

const resolveDocumentPageElement = (): HTMLElement | null => {
  const pages = Array.from(root.querySelectorAll<HTMLElement>('section.thumbnail-docx'));
  pages.slice(1).forEach(page => { page.style.display = 'none'; });
  const firstPage = pages[0];
  if (firstPage) return firstPage;
  return Array.from(root.children).find(
    (child): child is HTMLElement => (
      child instanceof HTMLElement && !NON_CONTENT_TAGS.includes(child.tagName)
    ),
  ) ?? null;
};

const renderSpreadsheet = async (
  request: LibraryThumbnailRenderRequest,
  bytes: Uint8Array,
): Promise<string> => {
  const XLSX = await import('xlsx');
  const workbook = XLSX.read(toArrayBuffer(bytes), { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  const worksheet = firstSheetName ? workbook.Sheets[firstSheetName] : undefined;
  if (!worksheet) throw new Error('Spreadsheet is empty');

  const range = worksheet['!ref']
    ? XLSX.utils.decode_range(worksheet['!ref'])
    : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
  const canvas = document.createElement('canvas');
  canvas.width = request.width;
  canvas.height = request.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Spreadsheet thumbnail canvas is unavailable');
  context.fillStyle = THUMBNAIL_SURFACE_COLOR;
  context.fillRect(0, 0, request.width, request.height);

  const padding = 8;
  const rowHeight = 25;
  const columnWidth = 112;
  const maxRow = Math.min(
    range.e.r,
    range.s.r + Math.floor((request.height - (padding * 2)) / rowHeight) - 1,
  );
  const maxColumn = Math.min(
    range.e.c,
    range.s.c + Math.floor((request.width - (padding * 2)) / columnWidth) - 1,
  );
  context.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif';
  context.textBaseline = 'middle';
  for (let rowIndex = range.s.r; rowIndex <= maxRow; rowIndex += 1) {
    for (let columnIndex = range.s.c; columnIndex <= maxColumn; columnIndex += 1) {
      const address = XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex });
      const value = worksheet[address];
      const text = value?.w ?? (value?.v === undefined ? '' : String(value.v));
      const x = padding + ((columnIndex - range.s.c) * columnWidth);
      const y = padding + ((rowIndex - range.s.r) * rowHeight);
      context.fillStyle = rowIndex === range.s.r ? '#e8eef9' : '#ffffff';
      context.fillRect(x, y, columnWidth, rowHeight);
      context.strokeStyle = '#dfe3e8';
      context.strokeRect(x + 0.5, y + 0.5, columnWidth, rowHeight);
      context.fillStyle = rowIndex === range.s.r ? '#28466f' : '#20242c';
      const clippedText = text.length > 16 ? `${text.slice(0, 15)}…` : text;
      context.fillText(clippedText, x + 6, y + (rowHeight / 2), columnWidth - 12);
    }
  }
  root.appendChild(canvas);
  return encodeCanvasPng(canvas);
};

const renderPptx = async (
  request: LibraryThumbnailRenderRequest,
  bytes: Uint8Array,
): Promise<Partial<LibraryThumbnailRenderMetrics>> => {
  const pptxPreview = await import('pptx-preview');
const {
    previewer,
    slide,
    slideCount,
    sourceHasVisualContent,
    sourceVisualElementCount,
  } = await renderPptxFirstSlide(
    pptxPreview,
    root,
    toArrayBuffer(bytes),
    640,
  );
  activeCleanup = () => previewer.destroy();
  const sourceMetrics = {
    slideCount,
    renderedSlideIndex: 0,
    sourceHasVisualContent,
    sourceVisualElementCount,
  };
  try {
    const readiness = await waitForPptxSlideReady(slide);
    const metrics = {
      ...sourceMetrics,
      ...readiness,
      hasVisualContent: sourceHasVisualContent || readiness.domHasVisualContent,
    };
    if (sourceHasVisualContent && !readiness.domHasVisualContent) {
      throw new LibraryThumbnailError(
        LibraryThumbnailFailureCode.PptxFirstSlideDomEmpty,
        'PPTX first slide source has content but rendered DOM is empty',
        metrics,
      );
    }
    await fitElement(slide, request.width, request.height, { padding: 4 });
    await waitForPptxSlideLayout(slide);
    return metrics;
  } catch (error) {
    throw withLibraryThumbnailErrorMetrics(
      error,
      LibraryThumbnailFailureCode.RendererFailed,
      sourceMetrics,
    );
  }
};

const renderHtml = async (
  request: LibraryThumbnailRenderRequest,
  bytes: Uint8Array,
): Promise<void> => {
  const source = new TextDecoder('utf-8').decode(bytes);
  const sanitized = DOMPurify.sanitize(source, {
    WHOLE_DOCUMENT: true,
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'link', 'meta', 'base'],
  });
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', '');
  iframe.srcdoc = sanitized;
  iframe.className = 'thumbnail-html-frame';
  iframe.style.width = `${request.width * 2}px`;
  iframe.style.height = `${request.height * 2}px`;
  iframe.style.transform = 'scale(0.5)';
  root.appendChild(iframe);
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('HTML preview timed out')), 3_000);
    iframe.addEventListener('load', () => {
      window.clearTimeout(timer);
      resolve();
    }, { once: true });
  });
};

const renderMermaid = async (
  request: LibraryThumbnailRenderRequest,
  bytes: Uint8Array,
): Promise<string> => {
  const mermaid = (await import('mermaid')).default;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'neutral',
  });
  const source = new TextDecoder('utf-8').decode(bytes);
  const renderId = `library-thumbnail-${Date.now()}`;
  const { svg } = await mermaid.render(renderId, source);
  const sanitizedSvg = DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
  });
  return renderImageBytesToPng(
    request,
    new TextEncoder().encode(sanitizedSvg),
    'image/svg+xml',
  );
};

const renderText = async (
  request: LibraryThumbnailRenderRequest,
  bytes: Uint8Array,
): Promise<string> => {
  const previewBytes = bytes.subarray(0, TEXT_PREVIEW_MAX_BYTES);
  const source = new TextDecoder('utf-8').decode(previewBytes);
  const canvas = document.createElement('canvas');
  canvas.width = request.width;
  canvas.height = request.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Text thumbnail canvas is unavailable');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, request.width, request.height);
  const padding = 18;
  const lineHeight = 20;
  const maxWidth = request.width - (padding * 2);
  const maxLines = Math.floor((request.height - (padding * 2)) / lineHeight);
  context.textBaseline = 'top';
  context.font = request.artifactType === LibraryArtifactType.Markdown
    ? '14px "Segoe UI", "Microsoft YaHei", sans-serif'
    : '13px Consolas, "SFMono-Regular", monospace';
  context.fillStyle = '#303640';

  const getFittingPrefixLength = (value: string): number => {
    let lower = 1;
    let upper = value.length;
    let best = 1;
    while (lower <= upper) {
      const middle = Math.floor((lower + upper) / 2);
      if (context.measureText(value.slice(0, middle)).width <= maxWidth) {
        best = middle;
        lower = middle + 1;
      } else {
        upper = middle - 1;
      }
    }
    return best;
  };
  const wrappedLines: string[] = [];
  for (const sourceLine of source.replace(/\t/g, '  ').split(/\r?\n/)) {
    if (!sourceLine) {
      wrappedLines.push('');
      continue;
    }
    let remaining = sourceLine;
    while (remaining.length > 0) {
      const end = getFittingPrefixLength(remaining);
      wrappedLines.push(remaining.slice(0, end));
      remaining = remaining.slice(end);
      if (wrappedLines.length >= maxLines) break;
    }
    if (wrappedLines.length >= maxLines) break;
  }
  wrappedLines.slice(0, maxLines).forEach((line, index) => {
    context.fillText(line, padding, padding + (index * lineHeight), maxWidth);
  });
  root.appendChild(canvas);
  return encodeCanvasPng(canvas);
};

const renderRequest = async (
  request: LibraryThumbnailRenderRequest,
): Promise<Partial<LibraryThumbnailRenderMetrics> & { pngBase64?: string }> => {
  const bytes = decodeBase64(request.contentBase64);
  if (request.artifactType === LibraryArtifactType.Image) {
    return { pngBase64: await renderImageBytesToPng(request, bytes) };
  }
  if (request.artifactType === LibraryArtifactType.Svg) {
    const source = new TextDecoder('utf-8').decode(bytes);
    const sanitizedSvg = DOMPurify.sanitize(source, {
      USE_PROFILES: { svg: true, svgFilters: true },
    });
    return {
      pngBase64: await renderImageBytesToPng(
        request,
        new TextEncoder().encode(sanitizedSvg),
        'image/svg+xml',
      ),
    };
  }
  if (request.artifactType === LibraryArtifactType.Video) {
    return { pngBase64: await renderVideo(request, bytes) };
  }
  if (request.artifactType === LibraryArtifactType.Html) {
    await renderHtml(request, bytes);
    return {};
  }
  if (request.artifactType === LibraryArtifactType.Mermaid) {
    return { pngBase64: await renderMermaid(request, bytes) };
  }
  if (request.artifactType === LibraryArtifactType.Markdown
    || request.artifactType === LibraryArtifactType.Text
    || request.artifactType === LibraryArtifactType.Code) {
    return { pngBase64: await renderText(request, bytes) };
  }
  if (request.extension === '.pdf') {
    return { pngBase64: await renderPdf(request, bytes) };
  }
  if (request.extension === '.docx') {
    await renderDocx(request, bytes);
    return {};
  }
  if (request.extension === '.pptx') {
    return renderPptx(request, bytes);
  }
  if (['.xls', '.xlsx', '.xlsm', '.csv', '.tsv'].includes(request.extension)) {
    return { pngBase64: await renderSpreadsheet(request, bytes) };
  }
  if (UNSUPPORTED_THUMBNAIL_OFFICE_EXTENSIONS.has(request.extension)) {
    throw new LibraryThumbnailError(
      LibraryThumbnailFailureCode.UnsupportedFormat,
      'Unsupported document thumbnail format',
    );
  }
  throw new Error('Unsupported document thumbnail format');
};

window.renderLibraryThumbnail = async request => {
  resetRoot();
  configureDocument(request);
  const startedAt = performance.now();
  try {
    const output = await renderRequest(request);
    await waitForStableLayout();
    // 画完了才亮 gen 色：这一刻之前截到的帧（页面 1:1、贴左上）都不合格。
    markPresentationReady(request);
    // 换色本身要再被合成一次，主进程才可能截到它。这里只把提交推出去，不等它
    // ——主机若合成慢，主进程的轮询会一直重取到看见 gen 色为止。
    await nextFrame();
    const { pngBase64, ...metrics } = output;
    return {
      success: true,
      renderGeneration: request.renderGeneration,
      pngBase64,
      metrics: {
        renderDurationMs: Math.round(performance.now() - startedAt),
        ...metrics,
      },
    };
  } catch (error) {
    const failure = getLibraryThumbnailFailureDetails(
      error,
      LibraryThumbnailFailureCode.RendererFailed,
    );
    resetRoot();
    return {
      success: false,
      renderGeneration: request.renderGeneration,
      error: failure.message,
      failureCode: failure.code,
      failureStage: failure.stage,
      metrics: {
        renderDurationMs: Math.round(performance.now() - startedAt),
        ...failure.metrics,
      },
    };
  }
};

document.documentElement.className = 'library-thumbnail-page';
document.body.className = 'library-thumbnail-page';
const style = document.createElement('style');
style.textContent = `
  * { box-sizing: border-box; }
  html.library-thumbnail-page,
  body.library-thumbnail-page {
    margin: 0;
    padding: 0;
    overflow: hidden;
    background: #f5f6f8;
    color: #20242c;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
  }
  #library-thumbnail-root {
    position: relative;
    overflow: hidden;
    background: #f5f6f8;
  }
  #library-thumbnail-presentation-stamp {
    position: absolute;
    left: 0;
    z-index: 2147483647;
    pointer-events: none;
  }
  .thumbnail-media {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    object-position: center;
  }
  #library-thumbnail-root > canvas {
    display: block;
  }
  .thumbnail-document-root {
    background: #eceff3 !important;
  }
  /* docx-preview names its wrapper from the className we pass it
     (thumbnail-docx becomes thumbnail-docx-wrapper), so the stock .docx-wrapper
     selector never matched and the wrapper kept its own gray background and
     30px padding - every docx thumbnail carried a gray band across the top. */
  .thumbnail-document-root .thumbnail-docx-wrapper,
  .thumbnail-document-root .docx-wrapper {
    padding: 0 !important;
    background: transparent !important;
  }
  .thumbnail-document-root section.thumbnail-docx {
    box-shadow: 0 2px 10px rgba(24, 31, 43, 0.18);
  }
  .thumbnail-sheet {
    border-collapse: collapse;
    table-layout: fixed;
    min-width: 620px;
    background: #fff;
    color: #20242c;
    font-size: 14px;
    line-height: 1.3;
    box-shadow: 0 2px 10px rgba(24, 31, 43, 0.14);
  }
  .thumbnail-sheet th,
  .thumbnail-sheet td {
    width: 110px;
    max-width: 110px;
    height: 28px;
    padding: 4px 7px;
    overflow: hidden;
    border: 1px solid #dfe3e8;
    text-align: left;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .thumbnail-sheet th {
    background: #e8eef9;
    color: #28466f;
    font-weight: 600;
  }
  .thumbnail-html-frame {
    position: absolute;
    inset: 0 auto auto 0;
    border: 0;
    background: #fff;
    transform-origin: top left;
  }
  .thumbnail-vector {
    display: inline-block;
    min-width: 160px;
    min-height: 100px;
  }
  .thumbnail-vector svg {
    display: block;
    max-width: none !important;
    height: auto;
  }
  .thumbnail-text-card {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #fff;
  }
  .thumbnail-text-header {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 26px;
    padding: 0 12px;
    background: #4f6df5;
    color: #fff;
    font: 600 11px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
    flex-shrink: 0;
  }
  .thumbnail-text-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 28px;
    height: 16px;
    padding: 0 5px;
    border-radius: 3px;
    background: rgba(255, 255, 255, 0.22);
    font-size: 9px;
    letter-spacing: 0.5px;
  }
  .thumbnail-text-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .thumbnail-text {
    flex: 1;
    margin: 0;
    padding: 18px 22px;
    overflow: hidden;
    background: #fff;
    color: #303641;
    font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .thumbnail-markdown {
    color: #252a32;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
    font-size: 15px;
    line-height: 1.65;
  }
`;
document.head.appendChild(style);
