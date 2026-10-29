import type { DraftAttachment } from '../../store/slices/coworkSlice';
import { isPdfFilePath } from './pdfVisionRender';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.tiff', '.tif', '.ico', '.avif']);

export function isImageAttachmentLike(attachment: Pick<DraftAttachment, 'isImage' | 'path'>): boolean {
  if (attachment.isImage) return true;
  const dotIndex = attachment.path.lastIndexOf('.');
  if (dotIndex === -1) return false;
  return IMAGE_EXTENSIONS.has(attachment.path.slice(dotIndex).toLowerCase());
}

/**
 * 是否「本该走视觉通道」的附件：图片（isImage 标志 / 图片扩展名）与 PDF。
 *
 * PDF 必须算进来（2026-10-29 修「切到可读图模型，提示依然不灭」）：
 *
 * 模型不可读图时添加 PDF，走的是 handleAddFile 的降级分支 —— 附件以**纯路径**落
 * 草稿，`isImage` 留空、`.pdf` 又不在图片扩展名白名单里，于是
 * `shouldShowImageVisionHint` 恒为 false。而横幅被 handleAddFile 命令式置成 true
 * 之后，唯一的熄灭途径是同名派生值变化触发 CoworkPromptInput 的 effect；派生值
 * 恒 false ⇒ 切到可读图模型是 false→false、effect 不跑，横幅就永远挂在那一行上。
 *
 * 换句话说：判定口径必须与添加入口一致。handleIncomingFiles 里
 * `fileIsImage = fileIsPdf || isImagePath(...)` 早就把 PDF 算作可视图附件了，只有
 * 这个纯函数漏掉了它，导致「命令式写入」与「派生写入」永远分叉。
 */
export function isVisionCapableAttachment(attachment: Pick<DraftAttachment, 'isImage' | 'path'>): boolean {
  return isImageAttachmentLike(attachment) || isPdfFilePath(attachment.path);
}

export function shouldShowImageVisionHint(
  attachments: Array<Pick<DraftAttachment, 'isImage' | 'path'>>,
  modelSupportsImage: boolean,
): boolean {
  if (modelSupportsImage) return false;
  return attachments.some(isVisionCapableAttachment);
}
