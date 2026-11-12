import { FolderIcon } from '@heroicons/react/24/solid';
import React, { useEffect, useState } from 'react';

import { getCoworkAttachmentImageDataUrls } from '../../../shared/cowork/imageAttachments';
import { i18nService } from '../../services/i18n';
import type { DraftAttachment } from '../../store/slices/coworkSlice';
import FileTypeIcon from '../icons/fileTypes/FileTypeIcon';
import { getFileTypeInfo, ImageFileIcon } from '../icons/fileTypes/index';
import XMarkIcon from '../icons/XMarkIcon';
import ImagePreviewModal, { type ImagePreviewSource } from './ImagePreviewModal';
import { isImageAttachmentLike } from './imageVisionHint';

interface AttachmentCardProps {
  attachment: DraftAttachment;
  onRemove: (path: string) => void;
  label?: string;
}

/**
 * Renders a single attachment as a card.
 * - Image attachments: horizontal filename card with a thumbnail
 * - Non-image attachments: horizontal card with file-type icon + name + type label
 */
const AttachmentCard: React.FC<AttachmentCardProps> = ({ attachment, onRemove, label }) => {
  if (isImageAttachmentLike(attachment)) {
    return <ImageCard attachment={attachment} onRemove={onRemove} label={label} />;
  }
  return <FileCard attachment={attachment} onRemove={onRemove} label={label} />;
};

const ImageCard: React.FC<AttachmentCardProps> = ({ attachment, onRemove }) => {
  // 一个附件可能带多张图（多页 PDF 每页一张）：卡片只显示首图，页数另标角标。
  const imageDataUrls = getCoworkAttachmentImageDataUrls(attachment);
  const primaryDataUrl = imageDataUrls[0] ?? null;
  const pageCount = imageDataUrls.length;
  const [thumbUrl, setThumbUrl] = useState<string | null>(primaryDataUrl);
  const [imgError, setImgError] = useState(false);
  const [loading, setLoading] = useState(!primaryDataUrl);
  const [preview, setPreview] = useState<ImagePreviewSource | null>(null);

  // If no dataUrl, try loading via IPC
  useEffect(() => {
    if (primaryDataUrl) {
      setThumbUrl(primaryDataUrl);
      setLoading(false);
      return;
    }
    if (!attachment.path || attachment.path.startsWith('inline:')) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const result = await window.electron.dialog.readFileAsDataUrl(attachment.path);
        if (!cancelled && result.success && result.dataUrl) {
          setThumbUrl(result.dataUrl);
        }
      } catch {
        // ignore – will show fallback icon
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [primaryDataUrl, attachment.path]);

  const showFallback = imgError || (!thumbUrl && !loading);

  return (
    <div
      className="group relative h-12 w-[186px] shrink-0 rounded-lg bg-[#F5F5F5] dark:bg-surface-raised"
      data-prompt-image-card="true"
      title={attachment.path}
    >
      <button
        type="button"
        className="flex h-full w-full items-center gap-2.5 rounded-lg px-2.5 text-left disabled:cursor-default"
        disabled={loading || showFallback}
        onClick={() => { if (thumbUrl) setPreview({ src: thumbUrl, name: attachment.name, alt: attachment.name }); }}
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-black/[0.08] dark:border-border">
          {loading || showFallback ? (
            <ImageFileIcon className={`h-5 w-5 text-blue-400${loading ? ' animate-pulse' : ''}`} />
          ) : (
            <img src={thumbUrl!} alt="" className="h-full w-full object-cover" onError={() => setImgError(true)} draggable={false} />
          )}
        </span>
        <span className="flex w-[115px] min-w-0 flex-col justify-center">
          <span className="truncate text-[13px] font-normal leading-5 text-[#3D3D3D] dark:text-foreground">
            {attachment.name}
          </span>
          {pageCount > 1 && <span className="truncate text-[11px] leading-4 text-secondary">
            {i18nService.t('coworkAttachmentPageCount').replace('{count}', String(pageCount))}
          </span>}
        </span>
      </button>
      <button
        type="button"
        onClick={() => onRemove(attachment.path)}
        className="absolute -right-2 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-[#181818] text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
        aria-label={i18nService.t('coworkAttachmentRemove')}
        title={i18nService.t('coworkAttachmentRemove')}
      >
        <XMarkIcon className="h-3 w-3" />
      </button>

      <ImagePreviewModal image={preview} onClose={() => setPreview(null)} />
    </div>
  );
};

// ── Non-image file card ───────────────────────────────────────────

const FileCard: React.FC<AttachmentCardProps> = ({ attachment, onRemove, label }) => {
  const { label: typeLabel } = getFileTypeInfo(attachment.name);
  const displayTypeLabel = attachment.isDirectory ? i18nService.t('folderAttachmentType') : typeLabel;

  return (
    <div
      className="group relative flex h-[68px] w-[220px] flex-shrink-0 items-center gap-3 rounded-xl border border-border bg-background px-3 shadow-subtle dark:bg-surface"
      title={attachment.path}
    >
      {/* File type icon */}
      <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl bg-surface-raised">
        {attachment.isDirectory ? (
          <FolderIcon className="h-7 w-7 flex-shrink-0 text-amber-500" />
        ) : (
          <FileTypeIcon fileName={attachment.name} className="h-7 w-7 flex-shrink-0" />
        )}
      </div>

      {/* File name + type label */}
      <div className="flex min-w-0 flex-1 flex-col justify-center pr-4">
        <span className="truncate text-sm font-medium text-foreground">
          {label ? `${label} · ${attachment.name}` : attachment.name}
        </span>
        <span className="mt-0.5 text-xs text-secondary">
          {displayTypeLabel}
        </span>
      </div>

      {/* Delete button — top-right */}
      <button
        type="button"
        onClick={() => onRemove(attachment.path)}
        className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-neutral-950 text-white shadow-subtle hover:bg-neutral-800"
        aria-label={i18nService.t('coworkAttachmentRemove')}
        title={i18nService.t('coworkAttachmentRemove')}
      >
        <XMarkIcon className="h-2.5 w-2.5" />
      </button>
    </div>
  );
};

export default AttachmentCard;
