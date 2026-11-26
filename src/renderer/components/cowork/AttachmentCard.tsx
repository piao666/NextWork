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
 * 占位卡的进度条（2026-11-26）：灰底、蓝色填充随 uploadProgress 增长。
 * 出现在卡片底边 4px。progress 始终有值（拿不到真实进度时由伪进度兜底），
 * 所以是确定型进度条，不做 indeterminate 动画。
 */
const AttachmentProgressBar: React.FC<{ progress: number }> = ({ progress }) => (
  <div
    data-attachment-upload-progress="true"
    className="absolute bottom-0 left-0 right-0 h-1 overflow-hidden rounded-b-lg bg-black/10 dark:bg-white/10"
  >
    <div
      className="h-full bg-blue-500 transition-[width] duration-300 ease-out"
      style={{ width: `${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%` }}
    />
  </div>
);

const uploadingPercentLabel = (progress: number): string =>
  i18nService.t('coworkAttachmentUploadingPercent').replace('{percent}', String(Math.round(Math.max(0, Math.min(1, progress)) * 100)));

/** 附件是否处于预处理占位态（读文件/渲 PDF 页期间）。 */
const getUploadProgress = (attachment: DraftAttachment): number | null =>
  typeof attachment.uploadProgress === 'number' ? attachment.uploadProgress : null;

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
  const uploadProgress = getUploadProgress(attachment);
  const uploading = uploadProgress !== null;
  if (uploading) {
    console.debug('[AttachmentUpload] image card renders uploading', { path: attachment.path, progress: uploadProgress });
  }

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
    // 占位期（uploadProgress 存在）跳过：此刻多半还没渲出页图，读一次原始字节
    // 只会得到 <img> 加载不了的 data URL。完成时 primaryDataUrl 变化会重新触发。
    if (getUploadProgress(attachment) !== null) {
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
  }, [primaryDataUrl, attachment]);

  const showFallback = imgError || (!thumbUrl && !loading);

  return (
    <div
      className="group relative h-12 w-[186px] shrink-0 overflow-hidden rounded-lg bg-[#F5F5F5] dark:bg-surface-raised"
      data-prompt-image-card="true"
      data-attachment-uploading={uploading ? 'true' : undefined}
      title={attachment.path}
    >
      <button
        type="button"
        className="flex h-full w-full items-center gap-2.5 rounded-lg px-2.5 pb-1 text-left disabled:cursor-default"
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
          {uploading && uploadProgress !== null && (
            <span className="truncate text-[11px] leading-4 text-secondary">
              {uploadingPercentLabel(uploadProgress)}
            </span>
          )}
          {!uploading && pageCount > 1 && <span className="truncate text-[11px] leading-4 text-secondary">
            {i18nService.t('coworkAttachmentPageCount').replace('{count}', String(pageCount))}
          </span>}
        </span>
      </button>
      {/* 占位期不给删：upsert 完成时会把已删卡复活（upsert 对不存在的 path 是 append），
          取消语义要 hook 各个 await 点，先不做。 */}
      {!uploading && (
        <button
          type="button"
          onClick={() => onRemove(attachment.path)}
          className="absolute -right-2 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-[#181818] text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
          aria-label={i18nService.t('coworkAttachmentRemove')}
          title={i18nService.t('coworkAttachmentRemove')}
        >
          <XMarkIcon className="h-3 w-3" />
        </button>
      )}
      {uploading && uploadProgress !== null && <AttachmentProgressBar progress={uploadProgress} />}

      <ImagePreviewModal image={preview} onClose={() => setPreview(null)} />
    </div>
  );
};

// ── Non-image file card ───────────────────────────────────────────

const FileCard: React.FC<AttachmentCardProps> = ({ attachment, onRemove, label }) => {
  const { label: typeLabel } = getFileTypeInfo(attachment.name);
  const displayTypeLabel = attachment.isDirectory ? i18nService.t('folderAttachmentType') : typeLabel;
  const uploadProgress = getUploadProgress(attachment);
  const uploading = uploadProgress !== null;
  if (uploading) {
    console.debug('[AttachmentUpload] file card renders uploading', { path: attachment.path, progress: uploadProgress });
  }

  return (
    <div
      className="group relative flex h-[68px] w-[220px] flex-shrink-0 items-center gap-3 overflow-hidden rounded-xl border border-border bg-background px-3 shadow-subtle dark:bg-surface"
      data-attachment-uploading={uploading ? 'true' : undefined}
      title={attachment.path}
    >
      {/* File type icon */}
      <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl bg-surface-raised">
        {attachment.isDirectory ? (
          <FolderIcon className="h-7 w-7 flex-shrink-0 text-amber-500" />
        ) : (
          <FileTypeIcon fileName={attachment.name} className={`h-7 w-7 flex-shrink-0${uploading ? ' animate-pulse' : ''}`} />
        )}
      </div>

      {/* File name + type label */}
      <div className="flex min-w-0 flex-1 flex-col justify-center pr-4">
        <span className="truncate text-sm font-medium text-foreground">
          {label ? `${label} · ${attachment.name}` : attachment.name}
        </span>
        <span className="mt-0.5 text-xs text-secondary">
          {uploading && uploadProgress !== null
            ? uploadingPercentLabel(uploadProgress)
            : displayTypeLabel}
        </span>
      </div>

      {/* Delete button — top-right（占位期不给删，理由见 ImageCard 注释） */}
      {!uploading && (
        <button
          type="button"
          onClick={() => onRemove(attachment.path)}
          className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-neutral-950 text-white shadow-subtle hover:bg-neutral-800"
          aria-label={i18nService.t('coworkAttachmentRemove')}
          title={i18nService.t('coworkAttachmentRemove')}
        >
          <XMarkIcon className="h-2.5 w-2.5" />
        </button>
      )}
      {uploading && uploadProgress !== null && <AttachmentProgressBar progress={uploadProgress} />}
    </div>
  );
};

export default AttachmentCard;
