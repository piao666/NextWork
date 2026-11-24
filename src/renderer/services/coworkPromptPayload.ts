import {
  COWORK_IMAGE_ATTACHMENT_PREVIEW_FALLBACK_MAX_BYTES,
  type CoworkImageAttachmentPayload,
  getCoworkAttachmentImageDataUrls,
  validateCoworkImageAttachmentSize,
} from '../../shared/cowork/imageAttachments';
import {
  formatPastedTextAttachmentBlocks,
  isPastedTextAttachment,
} from '../../shared/cowork/pastedText';
import type { CoworkSelectedTextSnippet } from '../../shared/cowork/selectedText';
import {
  computeMediaLabels,
  extractMediaReferencesFromPrompt,
} from '../components/cowork/mediaMentionUtils';
import type { MediaAttachmentRef } from '../types/mediaGeneration';
import { imageEditUserPrompt } from './imageEditingPrompt';
import { toWebpDataUrl } from './imageConversion';

export interface CoworkPromptAttachment {
  imageEdit?: import('../../shared/imageEditing/types').ImageEditRequest;
  path: string;
  name: string;
  isImage?: boolean;
  isDirectory?: boolean;
  dataUrl?: string;
  /** 多页附件的逐页图片（PDF 专用）。语义与 DraftAttachment.dataUrls 一致。 */
  dataUrls?: string[];
  pastedText?: string;
}

export interface PreparedCoworkPromptPayload {
  finalPrompt: string;
  imageAttachments?: CoworkImageAttachmentPayload[];
  mediaReferences?: MediaAttachmentRef[];
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
}

export const CoworkPromptPayloadFailureCode = {
  ImageTooLarge: 'image_too_large',
  ImagePreviewFailed: 'image_preview_failed',
} as const;
export type CoworkPromptPayloadFailureCode =
  typeof CoworkPromptPayloadFailureCode[keyof typeof CoworkPromptPayloadFailureCode];

export interface CoworkPromptPayloadFailure {
  code: CoworkPromptPayloadFailureCode;
  attachmentName: string;
  sizeBytes?: number;
  maxBytes?: number;
}

export type PrepareCoworkPromptPayloadResult =
  | { success: true; payload: PreparedCoworkPromptPayload }
  | { success: false; failure: CoworkPromptPayloadFailure };

interface PrepareCoworkPromptPayloadOptions {
  basePrompt: string;
  attachments: CoworkPromptAttachment[];
  selectedTextSnippets: CoworkSelectedTextSnippet[];
  modelSupportsImage: boolean;
  readFileAsDataUrl?: (path: string) => Promise<{ success: boolean; dataUrl?: string }>;
  createImagePreviewDataUrl?: (dataUrl: string) => Promise<string>;
  fileLabel: string;
  folderLabel: string;
}

// 落进 metadata 的是「渲染副本」，不是用户原图（原图在 localPath，永远是 png/jpg，
// 这里不碰）。列表只按 32px 展示、点开时按 localPath 读原图，所以副本要小：
// 2026-11-20 诊断包里 54 张图累计 5.3MB，就是「≤512KB 原图原样存」造成的。
// 编码统一收口到全局 toWebpDataUrl（带缓存与并发去重）。
const IMAGE_ATTACHMENT_PREVIEW_MAX_DIMENSION = 256;
const IMAGE_ATTACHMENT_PREVIEW_QUALITY = 0.72;

const extractBase64FromDataUrl = (
  dataUrl: string,
): { mimeType: string; base64Data: string } | null => {
  const match = /^data:(.+);base64,(.*)$/.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1], base64Data: match[2] };
};

const createDefaultImagePreviewDataUrl = (dataUrl: string): Promise<string> => (
  toWebpDataUrl(dataUrl, IMAGE_ATTACHMENT_PREVIEW_MAX_DIMENSION, IMAGE_ATTACHMENT_PREVIEW_QUALITY)
);

export async function prepareCoworkPromptPayload(
  options: PrepareCoworkPromptPayloadOptions,
): Promise<PrepareCoworkPromptPayloadResult> {
  const imageAttachments: CoworkImageAttachmentPayload[] = [];
  const imageAttachmentPathsWithPayload = new Set<string>();
  const createPreview = options.createImagePreviewDataUrl ?? createDefaultImagePreviewDataUrl;

  for (const attachment of options.attachments) {
    // 多页 PDF 从这里展开：一个附件可能带 N 张图（每页一张），逐张进 imageAttachments。
    let imageDataUrls = getCoworkAttachmentImageDataUrls(attachment);
    if (
      attachment.isImage
      && imageDataUrls.length === 0
      && options.modelSupportsImage
      && !attachment.path.startsWith('inline:')
      && options.readFileAsDataUrl
    ) {
      try {
        const result = await options.readFileAsDataUrl(attachment.path);
        if (result.success && result.dataUrl) {
          imageDataUrls = [result.dataUrl];
        }
      } catch {
        // Keep the attachment as a path when the file cannot be rehydrated.
      }
    }

    if (!attachment.isImage || imageDataUrls.length === 0) continue;

    // 一个附件可能出多张图（多页 PDF），逐张产出 payload —— 引擎侧本来就是
    // 「一条 imageAttachments = 一张图」，这里保持同一形状，引擎侧无需改动。
    let pushedAny = false;
    for (const imageDataUrl of imageDataUrls) {
      const extracted = extractBase64FromDataUrl(imageDataUrl);
      if (!extracted) continue;

      const sizeValidation = validateCoworkImageAttachmentSize({
        base64Data: extracted.base64Data,
      });
      if (!sizeValidation.ok) {
        return {
          success: false,
          failure: {
            code: CoworkPromptPayloadFailureCode.ImageTooLarge,
            attachmentName: attachment.name,
            sizeBytes: sizeValidation.sizeBytes,
            maxBytes: sizeValidation.maxBytes,
          },
        };
      }

      let previewMimeType: string | undefined;
      let previewBase64Data: string | undefined;
      // 所有图片都生成渲染副本。原先只有 >512KB 才生成，≤512KB 的原图会整张
      // base64 落进 metadata（2026-11-20 实测 54 张累计 5.3MB）。
      try {
        const preview = extractBase64FromDataUrl(await createPreview(imageDataUrl));
        if (preview) {
          previewMimeType = preview.mimeType;
          previewBase64Data = preview.base64Data;
        }
      } catch {
        // 小图仍可由 buildCoworkImageAttachmentPreview 用原图兜底；大图按失败处理。
      }
      // toWebpDataUrl 转换失败会原样返回输入，这里识别出「没有变小」的大图，
      // 避免把原图整张塞回 metadata。
      const previewDidNotShrink = previewBase64Data === extracted.base64Data;
      if (
        !previewBase64Data
        || (previewDidNotShrink && sizeValidation.sizeBytes > COWORK_IMAGE_ATTACHMENT_PREVIEW_FALLBACK_MAX_BYTES)
      ) {
        return {
          success: false,
          failure: {
            code: CoworkPromptPayloadFailureCode.ImagePreviewFailed,
            attachmentName: attachment.name,
          },
        };
      }

      imageAttachments.push({
        name: attachment.name,
        mimeType: extracted.mimeType,
        base64Data: extracted.base64Data,
        sizeBytes: sizeValidation.sizeBytes,
        ...(!attachment.path.startsWith('inline:') ? { localPath: attachment.path } : {}),
        ...(previewMimeType && previewBase64Data ? { previewMimeType, previewBase64Data } : {}),
      });
      pushedAny = true;
    }
    if (pushedAny) imageAttachmentPathsWithPayload.add(attachment.path);
  }

  const attachmentLines = options.attachments
    .filter(attachment => (
      !attachment.path.startsWith('inline:')
      && !attachment.imageEdit
      && !isPastedTextAttachment(attachment)
      && !(attachment.isImage && imageAttachmentPathsWithPayload.has(attachment.path))
    ))
    .map(attachment => `${attachment.isDirectory ? options.folderLabel : options.fileLabel}: ${attachment.path}`)
    .join('\n');
  const basePrompt = [options.basePrompt, ...formatPastedTextAttachmentBlocks(options.attachments)]
    .filter(Boolean)
    .join('\n\n');
  let finalPrompt = basePrompt
    ? (attachmentLines ? `${basePrompt}\n\n${attachmentLines}` : basePrompt)
    : attachmentLines;
  const mediaLabels = computeMediaLabels(options.attachments);
  const editLines = mediaLabels
    .filter(item => item.attachment.imageEdit)
    .map(item => `@${item.label} ${imageEditUserPrompt(item.attachment.imageEdit!)}`);
  if (editLines.length) finalPrompt = [finalPrompt, ...editLines].filter(Boolean).join('\n\n');
  const mediaReferences = extractMediaReferencesFromPrompt(finalPrompt, mediaLabels);

  return {
    success: true,
    payload: {
      finalPrompt,
      imageAttachments: imageAttachments.length > 0 ? imageAttachments : undefined,
      mediaReferences: mediaReferences.length > 0 ? mediaReferences : undefined,
      selectedTextSnippets: options.selectedTextSnippets.length > 0
        ? options.selectedTextSnippets
        : undefined,
    },
  };
}
