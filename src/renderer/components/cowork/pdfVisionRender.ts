/**
 * PDF 附件 → 多页图片（2026-10-12，2026-10-23 改为「全页渲染 + 分批发送」）。
 *
 * 为什么要给 PDF 单独开这条路：引擎确实认 `application/pdf`（归 document 类、上限
 * 100MB），但 document 附件会被 `hydrationSuppressed` —— 模型只拿到
 * `media://inbound/<id>` 路径，正文里那条 `[media attached: ...]` 被删掉；核心又
 * **不带 PDF 抽取器**（要靠插件的 `contracts.documentExtractors`，环境里一个都没有，
 * 真走到那步报 `PDF extraction disabled or unavailable`）。所以那条路是死路：不报错，
 * 但模型看不到内容。唯一可行 = 客户端把 PDF 渲成图片，借既有的 image 通道送过去
 * （引擎 image 分支、vision 路由 `turnImageCount>0` 都已存在）。
 *
 * 本模块替代原先的「借道图库缩略图管道」（DialogIpc.GenerateThumbnail → renderPdf）。
 * 那条路每次只出一张图，且 PDF 分支写死 `getPage(1)` —— 多页文档除封面外全部对
 * 模型不存在，而模型不知道还有更多页，会拿封面当全文给结论（客户 2026-10-12 反馈
 * 的「PDF 被识别成了图片」就是从这条链路看出来的）。改成在这里一次性渲染全部页的
 * 好处：不必给缩略图管道加页码维度（那会牵连它的缓存键、缓存版本与只用于日志的
 * metrics 回传），也省掉把十几 MB base64 穿过 executeJavaScript。
 *
 * 2026-10-23 的改动：本模块**不再**按页数拒绝（原来是 10 页，触发即拒绝添加附件，
 * 用户手里的 50 页文档等于压根读不了）。现在照渲全部页，切批交给
 * `pdfVisionBatching.planPdfVisionBatches`，一批一轮自动续发。这里只剩两个防 OOM 的
 * 宽闸门：整份页数（PdfVisionMaxPages）与整份页图总字节（PdfVisionMaxTotalBytes），
 * 两者都是「明确拒绝并提示」，不是静默截断。
 *
 * 尺寸仍必须是 PdfVisionRenderSize 那样的高分辨率竖版：图库卡片的 480x270 横版下
 * A4 正文的小字不足 4px，模型认不出就会自己编人名 —— 测试实测：陶维婷的简历被读成
 * 「黄晓轩、男」。渲染模式则照抄 documentShareSnapshot 的 snapshotPdf（同为 renderer
 * 内 pdfjs 多页渲染），但编码必须保持 PNG，下游按 image/png 走既有的图片通道与校验。
 */

import { estimateBase64DecodedBytes } from '../../../shared/cowork/imageAttachments';
import {
  PdfVisionMaxPages,
  PdfVisionMaxTotalBytes,
  PdfVisionRenderSize,
} from '../../../shared/library/thumbnail';
import { getPdfJsDocumentOptions, getPdfJsWorkerSrc } from '../../utils/pdfjsAssets';

/**
 * 附件路径是否 PDF。全仓唯一判据 —— 添加入口（CoworkPromptInput）与重编辑恢复
 * （CoworkSessionDetail）都按它决定「走渲染」还是「直接读图」，两边各写一遍迟早会漏。
 */
export const isPdfFilePath = (filePath: string): boolean =>
  filePath.toLowerCase().endsWith('.pdf');

/** 页面底色。PDF 页在没画东西的地方是透明的，不铺底会渲出透明 PNG。 */
const PDF_VISION_SURFACE_COLOR = '#f5f6f8';
/** 页面四周留白，与图库缩略图的 PDF 分支取值一致。 */
const PDF_VISION_PADDING_PX = 10;

export type PdfVisionFailureReason =
  | 'read_failed'
  | 'invalid_pdf'
  | 'too_many_pages'
  | 'too_large'
  | 'render_failed';

export interface PdfVisionFailure {
  reason: PdfVisionFailureReason;
  /** 页数闸门触发时带上总页数，供调用方拼提示文案。 */
  pageCount?: number;
  message?: string;
}

export type PdfVisionRenderResult =
  | { success: true; pageCount: number; dataUrls: string[] }
  | { success: false; failure: PdfVisionFailure };

const decodeBase64ToBytes = (base64: string): Uint8Array => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

/**
 * 读原始字节。
 *
 * 走 readFileAsDataUrl 而不是新开一条二进制 IPC：产物预览的分享链就是这么做的
 * （documentShareSnapshot 的 resolveDocumentBuffer），且附件体积有上限兜着。
 * 注意它会在主线程上逐字节 atob，所以只读一次、读到的字节复用给 pdfjs。
 */
const readFileAsBytes = async (nativePath: string): Promise<Uint8Array | null> => {
  const result = await window.electron.dialog.readFileAsDataUrl(nativePath);
  if (!result?.success || !result.dataUrl) return null;
  const commaIndex = result.dataUrl.indexOf(',');
  if (commaIndex < 0) return null;
  if (!/;base64$/i.test(result.dataUrl.slice(0, commaIndex))) return null;
  return decodeBase64ToBytes(result.dataUrl.slice(commaIndex + 1));
};

/**
 * 把 PDF 的每一页渲成 PNG data URL。
 *
 * 只剩两道**防 OOM** 的宽闸门（整份页数、整份总字节），任一触发都整体失败、
 * 不产图 —— 调用方据此拒绝添加附件并提示。刻意不做「读前 N 页」的静默截断：
 * 静默丢内容正是 2026-10-12 那次要修的毛病。
 *
 * 「单轮装不下」不再是本模块的事：整份渲完之后由 planPdfVisionBatches 切批，
 * 超出的批次走排队续发（见 services/coworkPdfBatchQueue.ts）。
 *
 * onProgress：每渲完一页回调一次（done/total），供输入框占位卡的进度条用。
 * 读字节与 pdfjs 解析阶段没有进度事件，那一段由调用方的伪进度兜着。
 */
export async function renderPdfPagesForVision(
  nativePath: string,
  onProgress?: (donePages: number, totalPages: number) => void,
): Promise<PdfVisionRenderResult> {
  let bytes: Uint8Array | null = null;
  try {
    bytes = await readFileAsBytes(nativePath);
  } catch (error) {
    console.warn('[pdfVisionRender] failed to read pdf source:', error);
  }
  if (!bytes || bytes.length === 0) {
    return { success: false, failure: { reason: 'read_failed' } };
  }

  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = getPdfJsWorkerSrc();

  // 必须带 cmaps/standard_fonts：缺了它们，未嵌入字形的中文 CID 字体 PDF
  // 会渲成「只有表格线、没有文字」。
  const loadingTask = pdfjs.getDocument({
    data: bytes,
    ...getPdfJsDocumentOptions(),
  });

  let pdf: Awaited<typeof loadingTask.promise> | undefined;
  try {
    pdf = await loadingTask.promise;
  } catch (error) {
    return {
      success: false,
      failure: {
        reason: 'invalid_pdf',
        message: error instanceof Error ? error.message : undefined,
      },
    };
  }
  if (!pdf) {
    return { success: false, failure: { reason: 'invalid_pdf' } };
  }

  try {
    const pageCount = pdf.numPages;
    if (!Number.isFinite(pageCount) || pageCount < 1) {
      return { success: false, failure: { reason: 'invalid_pdf' } };
    }
    if (pageCount > PdfVisionMaxPages) {
      return { success: false, failure: { reason: 'too_many_pages', pageCount } };
    }
    onProgress?.(0, pageCount);

    const { width, height } = PdfVisionRenderSize;
    const dataUrls: string[] = [];
    let totalBytes = 0;

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.min(
        (width - PDF_VISION_PADDING_PX * 2) / baseViewport.width,
        (height - PDF_VISION_PADDING_PX * 2) / baseViewport.height,
      );
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('PDF page canvas is unavailable');
      context.fillStyle = PDF_VISION_SURFACE_COLOR;
      context.fillRect(0, 0, width, height);

      const left = (width - viewport.width) / 2;
      const top = (height - viewport.height) / 2;
      await page.render({
        canvasContext: context,
        viewport,
        transform: [1, 0, 0, 1, left, top],
      }).promise;

      const dataUrl = canvas.toDataURL('image/png');
      // 立刻释放 canvas 后备存储：这个尺寸下一张 live canvas 就是几 MB，
      // 逐页留到 GC 会顶爆渲染进程（与 documentShareSnapshot 同一处理）。
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();

      const pageBytes = estimateBase64DecodedBytes(dataUrl);
      totalBytes += pageBytes;
      // 逐页体积进日志：切批的 12MB 预算（PdfVisionBatchMaxBytes）是按「base64 膨胀
      // 4/3 + 给 chat.send 留余量」倒推的，真实单页体积（文字页 vs 扫描件）差很多，
      // 出问题时靠这行校准，而不是继续猜。
      console.debug('[pdfVisionRender] page rendered', {
        pageNumber,
        pageCount,
        pageBytes,
        totalBytes,
      });
      if (totalBytes > PdfVisionMaxTotalBytes) {
        return { success: false, failure: { reason: 'too_large', pageCount } };
      }
      dataUrls.push(dataUrl);
      onProgress?.(pageNumber, pageCount);
    }

    return { success: true, pageCount, dataUrls };
  } catch (error) {
    return {
      success: false,
      failure: {
        reason: 'render_failed',
        message: error instanceof Error ? error.message : undefined,
      },
    };
  } finally {
    await pdf.destroy().catch(() => undefined);
  }
}