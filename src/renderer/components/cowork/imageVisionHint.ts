import type { DraftAttachment } from '../../store/slices/coworkSlice';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.tiff', '.tif', '.ico', '.avif']);

export function isImageAttachmentLike(attachment: Pick<DraftAttachment, 'isImage' | 'path'>): boolean {
  if (attachment.isImage) return true;
  const dotIndex = attachment.path.lastIndexOf('.');
  if (dotIndex === -1) return false;
  return IMAGE_EXTENSIONS.has(attachment.path.slice(dotIndex).toLowerCase());
}

export function shouldShowImageVisionHint(
  attachments: Array<Pick<DraftAttachment, 'isImage' | 'path'>>,
  modelSupportsImage: boolean,
): boolean {
  if (modelSupportsImage) return false;
  return attachments.some(isImageAttachmentLike);
}
