/**
 * 从**落库后的用户消息**还原出可以重新发给模型的图片附件。
 *
 * 【2026-12-08 线上 1.2.0，诊断包「合同内容整理(续1)」c1f5a022】为什么需要它：
 * 用户发「根据附件用一段话整理合同交付内容」+ 一份 10 页的 PDF（应用渲成 10 张页图），
 * 那一轮超时了。之后用户点「继续」，模型却回「没有看到附件，请发送合同文件或功能
 * 清单图片，我再整理。」—— 模型说的是实话：重发出去的请求里一张图都没有。
 *
 * 根因在落库口径：主进程 addMessage 时**只把预览图写进 metadata**
 * （`imageAttachmentPreviews`，webp 缩略图、每页几 KB、只够界面展示），发给模型的
 * 原图（`imageAttachments`）不入库。而重试/重发取的恰恰是 `metadata.imageAttachments`
 * —— 在落库消息里它永远是空的。于是「带附件重试」这条路的附件部分从一开始就没通过：
 * 没有附件的会话看不出来，一带图就原形毕露。
 *
 * 原图虽然不在库里，但预览图带着原文件的 `localPath`（PDF 是原 PDF 的路径，图片是
 * 图片自己的路径），所以可以按路径把原图**重新读回来**：PDF 必须重新渲染全部页
 * （直接读出来的是 PDF 原文，不是页图），普通图片直接读文件。
 *
 * 这段读回逻辑原先内联在「重新编辑」（CoworkSessionDetail.handleReEdit）里，只有那
 * 一个入口用。重试/重发是同一个需求的另一个入口 —— 2026-12-08 用户原话：「按道理
 * 人家点击重试，肯定是重试之前的模型超时啊」「也就是说我们这块重试没有携带图片导致
 * 的，修」。所以抽到这里，两个入口共用，避免各写一遍迟早走样。
 *
 * 边界（刻意如此）：
 *   - 消息自带 `imageAttachments` 时原样返回 —— 那是还没落库的内存态消息，图是全的；
 *   - 没有预览图 ⇒ 返回空数组（这条消息本来就没带图）；
 *   - 预览图没有 `localPath`、文件读不回来 ⇒ 返回 `null`，由调用方决定怎么提示。
 *     **不拿预览图凑数**：webp 缩略图送进模型，正文小字根本认不出，等于让模型
 *     看着马赛克下结论，比明确告诉用户「原图找不到了」更糟。
 */

import { isPdfFilePath, renderPdfPagesForVision } from './pdfVisionRender';

export type RestorableImageAttachment = {
  name: string;
  mimeType: string;
  base64Data: string;
  localPath?: string;
  previewMimeType?: string;
  previewBase64Data?: string;
};

export type RestorableImageAttachmentPreview = {
  name: string;
  localPath?: string;
};

export type RestorableAttachmentMessage = {
  imageAttachments?: RestorableImageAttachment[] | undefined;
  imageAttachmentPreviews?: RestorableImageAttachmentPreview[] | undefined;
};

export type RestoreImageAttachmentsResult =
  | { ok: true; attachments: RestorableImageAttachment[] }
  | { ok: false };

/** 单个原文件读出来的图片 data URL 列表（PDF 一份文件对应多页）。 */
export type ReadOriginalImageDataUrls = (nativePath: string) => Promise<string[] | null>;

const parseDataUrl = (dataUrl: string): { mimeType: string; base64Data: string } | null => {
  const match = /^data:(.+);base64,(.*)$/s.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1], base64Data: match[2] };
};

/**
 * 默认的原图读取：PDF 走整份渲染，其它按图片直接读。
 * 任何一步失败都返回 null（不打断、不弹提示，提示留给调用方）。
 */
export const readOriginalImageDataUrls: ReadOriginalImageDataUrls = async (nativePath) => {
  try {
    if (isPdfFilePath(nativePath)) {
      const rendered = await renderPdfPagesForVision(nativePath);
      return rendered.success ? rendered.dataUrls : null;
    }
    const readResult = await window.electron.dialog.readFileAsDataUrl(nativePath);
    if (!readResult?.success || !readResult.dataUrl) return null;
    return [readResult.dataUrl];
  } catch (error) {
    console.warn('[restoreImageAttachments] failed to read the original image file:', error);
    return null;
  }
};

/**
 * 还原一条用户消息的可发送图片附件。
 *
 * **同一个原文件只读一次**（2026-12-08 用现场数据跑出来的缺陷）：一份多页 PDF 落库时
 * 每一页各留一条预览，而它们带的是**同一个** PDF 的 localPath（现场：10 条预览 →
 * 同一个路径）。逐条预览都去读一遍，等于把这份 PDF 重渲 10 次、得到 100 张图 ——
 * 重试发出去的请求体积是原来的十倍。「重新编辑」原先没暴露这一点，是因为它把结果
 * 交给输入框的 setImageAttachments，由输入框按 localPath 合并成一个附件；重试是直接
 * 发送，没有那道合并，所以必须在读之前就按路径去重。
 *
 * PDF 的每一页都会带上同一个 localPath —— 输入框的 setImageAttachments 会按
 * localPath 把它们合回一个附件，直接经 onContinue 发送时下游也是这样认的。
 */
export const restoreImageAttachmentsFromMessage = async (
  message: RestorableAttachmentMessage | null | undefined,
  readImageDataUrls: ReadOriginalImageDataUrls = readOriginalImageDataUrls,
): Promise<RestoreImageAttachmentsResult> => {
  const existing = Array.isArray(message?.imageAttachments) ? message.imageAttachments : [];
  if (existing.length > 0) return { ok: true, attachments: existing };

  const previews = Array.isArray(message?.imageAttachmentPreviews) ? message.imageAttachmentPreviews : [];
  if (previews.length === 0) return { ok: true, attachments: [] };

  const restored: RestorableImageAttachment[] = [];
  const seenPaths = new Set<string>();
  for (const preview of previews) {
    const previewPath = preview.localPath?.trim();
    if (!previewPath) return { ok: false };
    if (seenPaths.has(previewPath)) continue;
    seenPaths.add(previewPath);
    const imageDataUrls = await readImageDataUrls(previewPath);
    if (!imageDataUrls || imageDataUrls.length === 0) return { ok: false };
    for (const imageDataUrl of imageDataUrls) {
      const extracted = parseDataUrl(imageDataUrl);
      if (!extracted) return { ok: false };
      restored.push({
        name: preview.name,
        mimeType: extracted.mimeType,
        base64Data: extracted.base64Data,
        localPath: previewPath,
      });
    }
  }
  return { ok: true, attachments: restored };
};
