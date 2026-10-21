import {
  getLibraryArtifactTypeForExtension,
  type LibraryArtifactType,
} from './constants';

export const LibraryThumbnailDimensions = {
  Width: 480,
  Height: 270,
} as const;

export interface LibraryThumbnailSize {
  width: number;
  height: number;
}

/**
 * cowork 的 PDF 附件专用尺寸（2026-10-09）。
 *
 * 必须高分辨率竖版（A4 比例约 150dpi），让正文铺满整页 —— 图库卡片用的
 * 480x270 横版下 A4 竖版页只占 176x250px，简历正文的小字不足 4px，模型认不出
 * 就会自己编人名（测试实测：陶维婷的简历被读成「黄晓轩、男」）。
 *
 * 2026-10-12 起由 CoworkPromptInput 的 pdfVisionRender 直接使用；在此之前它靠
 * 「借道图库缩略图管道」传入（那条路每次只出一张图，见下方 PdfVisionMaxPages）。
 * 图库卡片缩略图仍走 LibraryThumbnailDimensions，与本常量无关。
 */
export const PdfVisionRenderSize: LibraryThumbnailSize = {
  width: 1240,
  height: 1754,
};

/**
 * cowork 的 PDF 附件单轮最多读取页数（2026-10-12）。
 *
 * 在此之前只渲染第 1 页 —— 多页需求文档的后几页对模型完全不存在，而且模型
 * 不知道还有更多页，会拿封面页当全文给结论。改成全页渲染后必须有上限，因为
 * 每页都是一张 1240x1754 的无损 PNG，全量 base64 会进同一个 chat.send 帧，
 * 而那一帧有 30MB 硬上限（openclawRuntimeAdapter 的
 * OPENCLAW_CHAT_SEND_PAYLOAD_LIMIT_BYTES，安全线 29.5MB）。
 *
 * 超过此页数由调用方**拒绝添加附件**并提示（用户 2026-10-12 拍板的口径，
 * 不做静默截断 —— 静默丢页正是这次要修的毛病）。
 */
export const PdfVisionMaxPages = 10;

/**
 * 一整个 PDF 附件的页图总预算（解码后字节，2026-10-12）。
 *
 * 页数闸门挡不住「页数在限内但每页都很重」的情况：扫描件页没有文本层，
 * PNG 压不动，单页可以远超文字页的均值。这道闸门与 PdfVisionMaxPages 并列，
 * 触发时同样拒绝上传。
 *
 * 初值 12MB 是按「base64 膨胀 4/3 后约 16MB，给 chat.send 的 29.5MB 安全线留出
 * prompt、system 与其它附件的余量」倒推的；真实单页体积尚未实测，实现后需按
 * 日志校准（文字页与扫描件各测一次）。
 */
export const PdfVisionMaxTotalBytes = 12 * 1024 * 1024;

export const LibraryThumbnailPresentationStamp = {
  Height: 2,
  ColorTolerance: 12,
  /**
   * 本轮渲染「还没定位完成」时涂的色（2026-10-21）。
   *
   * 截图端的接受条件是「stamp == 本轮 renderGeneration 的色」，而 fit（缩放 +
   * 居中）是渲染中途才做的 DOM 改动 —— 只用 gen 色的话，同一轮里「fit 之前」
   * 那一帧同样是合格帧，先被截到就先被收下。渲染一开始先涂这个色，渲染真正画完
   * （含 fit）才换成 gen 色，截图端便只能收到画完的那一帧。
   *
   * 注意：这条**只治「同一轮里早于 fit 的帧」**，它在 Windows 上没复现过（纯属
   * 合成时序走运）。Retina 主机上「缩略图整体放大 2 倍、纸贴右缘溢出」是另一回事
   * —— 那是捕获帧按请求尺寸被切成了左上角象限，见
   * libraryThumbnailRenderer.ts 的 resolveCapturedContentRect，别把两者混为一谈。
   *
   * 取值必须与任何 gen 色都可区分：gen 色每个分量落在 [32, 223]，全 0 与它
   * 相差至少 32，远大于 ColorTolerance。
   */
  PendingColor: { red: 0, green: 0, blue: 0 },
} as const;

export interface LibraryThumbnailPresentationStampColor {
  red: number;
  green: number;
  blue: number;
}

export const getLibraryThumbnailPresentationStampColor = (
  renderGeneration: number,
): LibraryThumbnailPresentationStampColor => {
  const normalized = Math.max(0, Math.floor(renderGeneration));
  return {
    red: 32 + ((normalized * 73) % 192),
    green: 32 + ((normalized * 109) % 192),
    blue: 32 + ((normalized * 151) % 192),
  };
};

export const LibraryThumbnailLimits = {
  MaxSourceBytes: 64 * 1024 * 1024,
  RenderTimeoutMs: 12_000,
  CaptureTimeoutMs: 5_000,
  PresentationTimeoutMs: 3_000,
  MaxRenderAttempts: 2,
  // First wait (PresentationRetryDelayMs) and the ceiling it doubles up to
  // (PresentationRetryDelayMaxMs) between capture attempts, while waiting for
  // the window to commit a frame whose presentation stamp matches the current
  // render generation. A fixed short interval starves that commit rather than
  // catching it — see captureCommittedThumbnailPresentation.
  PresentationRetryDelayMs: 50,
  PresentationRetryDelayMaxMs: 300,
} as const;

export const LibraryThumbnailRequestPriority = {
  Visible: 0,
  NearViewport: 1,
  Background: 2,
} as const;

export type LibraryThumbnailRequestPriorityType = typeof LibraryThumbnailRequestPriority[
  keyof typeof LibraryThumbnailRequestPriority
];

export const LibraryThumbnailFailureStage = {
  Source: 'source',
  Renderer: 'renderer',
  PptxParse: 'pptx-parse',
  PptxFirstSlide: 'pptx-first-slide',
  PptxMedia: 'pptx-media',
  PptxLayout: 'pptx-layout',
  Presentation: 'presentation',
  Validation: 'validation',
  NativeFallback: 'native-fallback',
  Unknown: 'unknown',
} as const;

export type LibraryThumbnailFailureStageType = typeof LibraryThumbnailFailureStage[
  keyof typeof LibraryThumbnailFailureStage
];

export const LibraryThumbnailFailureCode = {
  SourceReadFailed: 'source_read_failed',
  SourceTooLarge: 'source_too_large',
  UnsupportedFormat: 'unsupported_format',
  RendererTimeout: 'renderer_timeout',
  RendererResponseInvalid: 'renderer_response_invalid',
  RenderGenerationMismatch: 'render_generation_mismatch',
  RendererFailed: 'renderer_failed',
  DirectPngInvalid: 'direct_png_invalid',
  PptxParseFailed: 'pptx_parse_failed',
  PptxNoSlides: 'pptx_no_slides',
  PptxFirstSlideDomMissing: 'pptx_first_slide_dom_missing',
  PptxFirstSlideDomEmpty: 'pptx_first_slide_dom_empty',
  PptxMediaLoadFailed: 'pptx_media_load_failed',
  PptxMediaTimeout: 'pptx_media_timeout',
  PptxLayoutUnstable: 'pptx_layout_unstable',
  PresentationFailed: 'presentation_failed',
  PresentationTimeout: 'presentation_timeout',
  CaptureTimeout: 'capture_timeout',
  CaptureEmpty: 'capture_empty',
  CaptureBlank: 'capture_blank',
  NativeThumbnailFailed: 'native_thumbnail_failed',
  NativeThumbnailEmpty: 'native_thumbnail_empty',
  NativeThumbnailBlank: 'native_thumbnail_blank',
  RequestCanceled: 'request_canceled',
  Unknown: 'unknown',
} as const;

export type LibraryThumbnailFailureCodeType = typeof LibraryThumbnailFailureCode[
  keyof typeof LibraryThumbnailFailureCode
];

const LIBRARY_THUMBNAIL_FAILURE_STAGE_BY_CODE: Record<
  LibraryThumbnailFailureCodeType,
  LibraryThumbnailFailureStageType
> = {
  [LibraryThumbnailFailureCode.SourceReadFailed]: LibraryThumbnailFailureStage.Source,
  [LibraryThumbnailFailureCode.SourceTooLarge]: LibraryThumbnailFailureStage.Source,
  [LibraryThumbnailFailureCode.UnsupportedFormat]: LibraryThumbnailFailureStage.Source,
  [LibraryThumbnailFailureCode.RendererTimeout]: LibraryThumbnailFailureStage.Renderer,
  [LibraryThumbnailFailureCode.RendererResponseInvalid]: LibraryThumbnailFailureStage.Renderer,
  [LibraryThumbnailFailureCode.RenderGenerationMismatch]: LibraryThumbnailFailureStage.Renderer,
  [LibraryThumbnailFailureCode.RendererFailed]: LibraryThumbnailFailureStage.Renderer,
  [LibraryThumbnailFailureCode.DirectPngInvalid]: LibraryThumbnailFailureStage.Validation,
  [LibraryThumbnailFailureCode.PptxParseFailed]: LibraryThumbnailFailureStage.PptxParse,
  [LibraryThumbnailFailureCode.PptxNoSlides]: LibraryThumbnailFailureStage.PptxParse,
  [LibraryThumbnailFailureCode.PptxFirstSlideDomMissing]: LibraryThumbnailFailureStage.PptxFirstSlide,
  [LibraryThumbnailFailureCode.PptxFirstSlideDomEmpty]: LibraryThumbnailFailureStage.PptxFirstSlide,
  [LibraryThumbnailFailureCode.PptxMediaLoadFailed]: LibraryThumbnailFailureStage.PptxMedia,
  [LibraryThumbnailFailureCode.PptxMediaTimeout]: LibraryThumbnailFailureStage.PptxMedia,
  [LibraryThumbnailFailureCode.PptxLayoutUnstable]: LibraryThumbnailFailureStage.PptxLayout,
  [LibraryThumbnailFailureCode.PresentationFailed]: LibraryThumbnailFailureStage.Presentation,
  [LibraryThumbnailFailureCode.PresentationTimeout]: LibraryThumbnailFailureStage.Presentation,
  [LibraryThumbnailFailureCode.CaptureTimeout]: LibraryThumbnailFailureStage.Presentation,
  [LibraryThumbnailFailureCode.CaptureEmpty]: LibraryThumbnailFailureStage.Validation,
  [LibraryThumbnailFailureCode.CaptureBlank]: LibraryThumbnailFailureStage.Validation,
  [LibraryThumbnailFailureCode.NativeThumbnailFailed]: LibraryThumbnailFailureStage.NativeFallback,
  [LibraryThumbnailFailureCode.NativeThumbnailEmpty]: LibraryThumbnailFailureStage.NativeFallback,
  [LibraryThumbnailFailureCode.NativeThumbnailBlank]: LibraryThumbnailFailureStage.NativeFallback,
  [LibraryThumbnailFailureCode.RequestCanceled]: LibraryThumbnailFailureStage.Renderer,
  [LibraryThumbnailFailureCode.Unknown]: LibraryThumbnailFailureStage.Unknown,
};

const LIBRARY_THUMBNAIL_RETRYABLE_FAILURE_CODES = new Set<
  LibraryThumbnailFailureCodeType
>([
  LibraryThumbnailFailureCode.SourceReadFailed,
  LibraryThumbnailFailureCode.RendererTimeout,
  LibraryThumbnailFailureCode.RendererResponseInvalid,
  LibraryThumbnailFailureCode.RenderGenerationMismatch,
  LibraryThumbnailFailureCode.RendererFailed,
  LibraryThumbnailFailureCode.DirectPngInvalid,
  LibraryThumbnailFailureCode.PptxMediaLoadFailed,
  LibraryThumbnailFailureCode.PptxMediaTimeout,
  LibraryThumbnailFailureCode.PptxLayoutUnstable,
  LibraryThumbnailFailureCode.PresentationFailed,
  LibraryThumbnailFailureCode.PresentationTimeout,
  LibraryThumbnailFailureCode.CaptureTimeout,
  LibraryThumbnailFailureCode.CaptureEmpty,
  LibraryThumbnailFailureCode.CaptureBlank,
  LibraryThumbnailFailureCode.NativeThumbnailFailed,
  LibraryThumbnailFailureCode.NativeThumbnailEmpty,
  LibraryThumbnailFailureCode.NativeThumbnailBlank,
]);

export const isLibraryThumbnailFailureRetryable = (
  code: LibraryThumbnailFailureCodeType,
): boolean => LIBRARY_THUMBNAIL_RETRYABLE_FAILURE_CODES.has(code);

export interface LibraryThumbnailGenerateRequest {
  filePath: string;
  requestId: string;
  priority: LibraryThumbnailRequestPriorityType;
  // 不传 = 用服务默认尺寸（图库卡片的 480x270）。传了 = 按该尺寸单独渲染并单独缓存。
  // 目前唯一的调用方（图库）不传；cowork 的 PDF 附件自 2026-10-12 起不再借道这条管道
  // （见 PdfVisionRenderSize），这里的尺寸能力留给以后需要更高分辨率的调用方。
  size?: LibraryThumbnailSize;
}

export interface LibraryThumbnailGenerateResponse {
  success: boolean;
  dataUrl?: string;
  error?: string;
  failureCode?: LibraryThumbnailFailureCodeType;
  failureStage?: LibraryThumbnailFailureStageType;
  retryable?: boolean;
}

export const getLibraryThumbnailFailureStage = (
  code: LibraryThumbnailFailureCodeType,
): LibraryThumbnailFailureStageType => LIBRARY_THUMBNAIL_FAILURE_STAGE_BY_CODE[code];

export const LibraryRasterThumbnailExtensions = [
  '.avif',
  '.bmp',
  '.gif',
  '.jpeg',
  '.jpg',
  '.png',
  '.webp',
] as const;

const LIBRARY_RASTER_THUMBNAIL_EXTENSION_SET = new Set<string>(
  LibraryRasterThumbnailExtensions,
);

export const isLibraryRasterThumbnailExtension = (extension: string): boolean => (
  LIBRARY_RASTER_THUMBNAIL_EXTENSION_SET.has(extension.trim().toLowerCase())
);

const LIBRARY_PRESENTED_THUMBNAIL_EXTENSION_SET = new Set([
  '.docx',
  '.htm',
  '.html',
  '.pptx',
]);

export const isLibraryDirectPngThumbnailExtension = (extension: string): boolean => {
  const normalized = extension.trim().toLowerCase();
  return getLibraryArtifactTypeForExtension(normalized) !== null
    && !LIBRARY_PRESENTED_THUMBNAIL_EXTENSION_SET.has(normalized);
};

export interface LibraryThumbnailRenderRequest {
  fileName: string;
  extension: string;
  artifactType: LibraryArtifactType;
  contentBase64: string;
  width: number;
  height: number;
  renderGeneration: number;
}

export interface LibraryThumbnailRenderResult {
  success: boolean;
  renderGeneration: number;
  pngBase64?: string;
  error?: string;
  failureCode?: LibraryThumbnailFailureCodeType;
  failureStage?: LibraryThumbnailFailureStageType;
  metrics?: LibraryThumbnailRenderMetrics;
}

export interface LibraryThumbnailRenderMetrics {
  renderDurationMs: number;
  sourceSizeBytes?: number;
  slideCount?: number;
  renderedSlideIndex?: number;
  sourceVisualElementCount?: number;
  sourceHasVisualContent?: boolean;
  domHasVisualContent?: boolean;
  imageCount?: number;
  decodedImageCount?: number;
  hasVisualContent?: boolean;
}

export class LibraryThumbnailError extends Error {
  readonly code: LibraryThumbnailFailureCodeType;
  readonly metrics?: Partial<LibraryThumbnailRenderMetrics>;

  constructor(
    code: LibraryThumbnailFailureCodeType,
    message: string,
    metrics?: Partial<LibraryThumbnailRenderMetrics>,
  ) {
    super(message);
    this.name = 'LibraryThumbnailError';
    this.code = code;
    this.metrics = metrics;
  }
}

export interface LibraryThumbnailFailureDetails {
  code: LibraryThumbnailFailureCodeType;
  stage: LibraryThumbnailFailureStageType;
  message: string;
  metrics?: Partial<LibraryThumbnailRenderMetrics>;
}

export const getLibraryThumbnailFailureDetails = (
  error: unknown,
  fallbackCode: LibraryThumbnailFailureCodeType = LibraryThumbnailFailureCode.Unknown,
  fallbackMessage = 'Thumbnail rendering failed',
): LibraryThumbnailFailureDetails => {
  const code = error instanceof LibraryThumbnailError ? error.code : fallbackCode;
  return {
    code,
    stage: getLibraryThumbnailFailureStage(code),
    message: error instanceof Error ? error.message : fallbackMessage,
    metrics: error instanceof LibraryThumbnailError ? error.metrics : undefined,
  };
};

export const withLibraryThumbnailErrorMetrics = (
  error: unknown,
  fallbackCode: LibraryThumbnailFailureCodeType,
  metrics: Partial<LibraryThumbnailRenderMetrics>,
  fallbackMessage = 'Thumbnail rendering failed',
): LibraryThumbnailError => {
  const failure = getLibraryThumbnailFailureDetails(error, fallbackCode, fallbackMessage);
  return new LibraryThumbnailError(
    failure.code,
    failure.message,
    { ...failure.metrics, ...metrics },
  );
};

export const createLibraryThumbnailRenderRequest = (
  fileName: string,
  contentBase64: string,
  width: number = LibraryThumbnailDimensions.Width,
  height: number = LibraryThumbnailDimensions.Height,
  renderGeneration = 0,
): LibraryThumbnailRenderRequest | null => {
  const dotIndex = fileName.lastIndexOf('.');
  const extension = dotIndex >= 0 ? fileName.slice(dotIndex).toLowerCase() : '';
  const artifactType = getLibraryArtifactTypeForExtension(extension);
  if (!artifactType) return null;
  return {
    fileName,
    extension,
    artifactType,
    contentBase64,
    width,
    height,
    renderGeneration,
  };
};
