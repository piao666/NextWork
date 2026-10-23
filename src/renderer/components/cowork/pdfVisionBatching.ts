/**
 * PDF 页图 → 批次计划（2026-10-23）。
 *
 * 为什么要切批：一条 chat.send 帧有 30MB 硬上限（openclawRuntimeAdapter 的
 * OPENCLAW_CHAT_SEND_PAYLOAD_LIMIT_BYTES，安全线 29.5MB），所以「一份 50 页的
 * PDF 一次送完」在物理上就不成立。2026-10-12 那版的处理是**拒绝添加附件**
 * （10 页硬闸门），落到用户身上就是「这份文档压根读不了」（2026-10-23 用户报）。
 *
 * 现在的处理：整份照渲（见 pdfVisionRender.ts），在这里按
 * PdfVisionBatchPages / PdfVisionBatchMaxBytes 切成若干批 —— 第 1 批随用户这一轮
 * 直接发出，其余批次进 steer 排队、每轮结束后自动续发（见
 * services/coworkPdfBatchQueue.ts）。模型因此是「一批一批地看」，而不是一次吞
 * 200 页图。
 *
 * 本模块是纯函数：只做切分与编号，不碰 store、不碰 i18n、不发请求。提示文案在
 * 调用点用 i18nService 拼（批次信息以结构化字段返回）。
 */

import {
  estimateBase64DecodedBytes,
  getCoworkAttachmentImageDataUrls,
} from '../../../shared/cowork/imageAttachments';
import {
  PdfVisionBatchMaxBytes,
  PdfVisionBatchPages,
  PdfVisionMaxBatches,
} from '../../../shared/library/thumbnail';
import type { CoworkPromptAttachment } from '../../services/coworkPromptPayload';

export interface PdfVisionFollowUpBatch {
  /** 这一批的附件（单个，带该批的页图）。形状与普通附件一致，下游 prepare 无需分支。 */
  attachments: CoworkPromptAttachment[];
  /** 该 PDF 的文件名，供提示文案。 */
  fileName: string;
  /** 本批在原 PDF 里的页范围（1-based，含两端）。 */
  pageFrom: number;
  pageTo: number;
  /** 在本 PDF 内的批号与总批数（「第 2/5 批」），第 1 批随本轮直接发出、不入队。 */
  batchIndex: number;
  batchTotal: number;
}

export interface PdfVisionBatchPlan {
  /** 随用户这一轮直接发出的附件：非多页附件原样 + 每个多页 PDF 的第 1 批。 */
  primaryAttachments: CoworkPromptAttachment[];
  /** 后续批次，按顺序入队（先发完前一个 PDF 的剩余批，再下一个 PDF）。 */
  followUpBatches: PdfVisionFollowUpBatch[];
  /** 被拆成多批的 PDF 数量。 */
  splitAttachmentCount: number;
  /** 这些 PDF 的总页数（提示文案用）。 */
  splitPageCount: number;
  /** 单个 PDF 的最大批数（提示文案用）。 */
  maxBatchesInFile: number;
}

export type PdfVisionBatchPlanFailureReason = 'too_many_batches';

export interface PdfVisionBatchPlanFailure {
  reason: PdfVisionBatchPlanFailureReason;
  fileName: string;
  batchCount: number;
  limit: number;
}

export type PdfVisionBatchPlanResult =
  | { ok: true; plan: PdfVisionBatchPlan }
  | { ok: false; failure: PdfVisionBatchPlanFailure };

interface PdfVisionPageChunk {
  from: number;
  to: number;
  pages: string[];
}

/**
 * 按页数与字节双阈值把一个 PDF 的页图切段。
 *
 * 两道条件任一生效就断批：页数挡「小图很多」，字节挡「页数不多但每页都是扫描件」。
 * 单页本身就超字节预算时独占一批（不切、不丢）—— 单页体积的最终裁决在下游
 * （COWORK_IMAGE_ATTACHMENT_MAX_BYTES 的单附件校验），这里只负责不让它把相邻页
 * 一起拖出预算。
 */
const chunkPdfVisionPages = (pages: readonly string[]): PdfVisionPageChunk[] => {
  const chunks: PdfVisionPageChunk[] = [];
  let current: PdfVisionPageChunk = { from: 1, to: 0, pages: [] };
  let currentBytes = 0;

  pages.forEach((page, index) => {
    const pageBytes = estimateBase64DecodedBytes(page);
    const pageNumber = index + 1;
    const overflow = current.pages.length > 0
      && (current.pages.length >= PdfVisionBatchPages
        || currentBytes + pageBytes > PdfVisionBatchMaxBytes);
    if (overflow) {
      chunks.push(current);
      current = { from: pageNumber, to: pageNumber, pages: [page] };
      currentBytes = pageBytes;
      return;
    }
    current.pages.push(page);
    current.to = pageNumber;
    currentBytes += pageBytes;
  });

  if (current.pages.length > 0) chunks.push(current);
  return chunks;
};

/**
 * 把附件列表切成「首批 + 后续批」。
 *
 * 不切批的附件（普通文件、单张图片）原样进首批 —— 只有多页附件（PDF 渲出来的
 * `dataUrls`）参与分批。整份 PDF 超过 PdfVisionMaxBatches 时返回失败，由调用方
 * 拒绝提交并提示（不静默丢页）。
 */
export const planPdfVisionBatches = (
  attachments: readonly CoworkPromptAttachment[],
): PdfVisionBatchPlanResult => {
  const primaryAttachments: CoworkPromptAttachment[] = [];
  const followUpBatches: PdfVisionFollowUpBatch[] = [];
  let splitAttachmentCount = 0;
  let splitPageCount = 0;
  let maxBatchesInFile = 0;

  for (const attachment of attachments) {
    const pages = getCoworkAttachmentImageDataUrls(attachment);
    if (pages.length === 0) {
      primaryAttachments.push(attachment);
      continue;
    }

    const chunks = chunkPdfVisionPages(pages);
    // 一批装得下就原样带走（含单图与短 PDF）：别把它算进「被拆分」，也别改写附件形态，
    // 下游的卡片、预览、载荷组装都按原样走。
    if (chunks.length <= 1) {
      primaryAttachments.push(attachment);
      continue;
    }
    if (chunks.length > PdfVisionMaxBatches) {
      return {
        ok: false,
        failure: {
          reason: 'too_many_batches',
          fileName: attachment.name,
          batchCount: chunks.length,
          limit: PdfVisionMaxBatches,
        },
      };
    }

    splitAttachmentCount += 1;
    splitPageCount += pages.length;
    maxBatchesInFile = Math.max(maxBatchesInFile, chunks.length);

    const [firstChunk, ...restChunks] = chunks;
    // 首批留在这一轮的附件里：卡片显示的还是这个 PDF（页数角标这时只显示本批页数，
    // 所以提示文案必须说清「共 N 页、分 M 批」，见调用点）。
    primaryAttachments.push({ ...attachment, dataUrls: firstChunk.pages, dataUrl: undefined });
    restChunks.forEach((chunk, index) => {
      followUpBatches.push({
        attachments: [{ ...attachment, dataUrls: chunk.pages, dataUrl: undefined }],
        fileName: attachment.name,
        pageFrom: chunk.from,
        pageTo: chunk.to,
        batchIndex: index + 2,
        batchTotal: chunks.length,
      });
    });
  }

  return {
    ok: true,
    plan: {
      primaryAttachments,
      followUpBatches,
      splitAttachmentCount,
      splitPageCount,
      maxBatchesInFile,
    },
  };
};