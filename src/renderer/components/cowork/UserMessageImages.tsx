import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { i18nService } from '../../services/i18n';
import type { CoworkImageAttachment } from '../../types/cowork';
import type { ImagePreviewSource } from './ImagePreviewModal';

export function getCollapsedImageCount(width: number, total: number, toggleWidth = 104): number {
  if (total <= 3 && total * 194 - 8 <= width) return total;
  return Math.min(total, 3, Math.max(1, Math.floor((width - toggleWidth) / 194)));
}

type PreviewImage = Pick<CoworkImageAttachment, 'name' | 'mimeType' | 'base64Data' | 'localPath'>;

interface UserMessageImagesProps {
  images: PreviewImage[];
  onPreview: (image: ImagePreviewSource) => void;
  className?: string;
}

/**
 * 列表里的缩略图懒解码：进入视口前不设 `src`，避免长会话一次解码几十张图。
 * 注意这里只影响「渲染副本」；点开预览时另行按 localPath 取原图。
 */
const LazyThumbnail: React.FC<{ src: string; alt: string; className: string }> = ({ src, alt, className }) => {
  const ref = useRef<HTMLImageElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (visible) return;
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '200px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);
  return (
    <img
      ref={ref}
      src={visible ? src : undefined}
      alt={alt}
      draggable={false}
      decoding="async"
      loading="lazy"
      className={className}
    />
  );
};

const isPdfPath = (filePath: string): boolean => /\.pdf$/i.test(filePath.split('?')[0] ?? '');

/** 与图片编辑器的可预览上限保持一致（IMAGE_EDIT_MAX_BYTES）；超过就用副本，不读原图。 */
const MAX_ORIGINAL_PREVIEW_BYTES = 20 * 1024 * 1024;

const UserMessageImages: React.FC<UserMessageImagesProps> = ({ images, onPreview, className = '' }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [width, setWidth] = useState(768);
  const [toggleWidth, setToggleWidth] = useState(104);
  const [expanded, setExpanded] = useState(false);
  const visibleCount = getCollapsedImageCount(width, images.length, toggleWidth);
  const canExpand = visibleCount < images.length;

  /**
   * 点开时优先按 localPath 取原图（用户原文件，png/jpg 原样，不转码）；
   * 取不到（inline 附件、文件已删、PDF 页图）就退回 metadata 里的渲染副本。
   */
  const handlePreviewImage = useCallback(async (image: PreviewImage) => {
    const fallbackSrc = `data:${image.mimeType};base64,${image.base64Data}`;
    const localPath = image.localPath;
    if (localPath && !isPdfPath(localPath)) {
      try {
        // 「20M 以内可预览」：先 stat 再读。readFileAsDataUrl 自身上限是 100MB，
        // 直接读会把超大文件塞进主线程；超过 20M 直接展示副本。
        const stat = await window.electron?.dialog?.statFile?.(localPath);
        const size = typeof stat?.size === 'number' ? stat.size : 0;
        if (!stat?.success || size <= 0 || size > MAX_ORIGINAL_PREVIEW_BYTES) {
          onPreview({ src: fallbackSrc, name: image.name, alt: image.name });
          return;
        }
        const result = await window.electron?.dialog?.readFileAsDataUrl(localPath);
        if (result?.success && result.dataUrl) {
          onPreview({ src: result.dataUrl, name: image.name, alt: image.name });
          return;
        }
      } catch {
        // 读原图失败就用缩略图，不让预览点不开。
      }
    }
    onPreview({ src: fallbackSrc, name: image.name, alt: image.name });
  }, [onPreview]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const toggle = toggleRef.current;
    const updateSizes = () => {
      setWidth(container.clientWidth);
      if (toggle) setToggleWidth(toggle.getBoundingClientRect().width);
    };
    const observer = new ResizeObserver(updateSizes);
    observer.observe(container);
    if (toggle) observer.observe(toggle);
    updateSizes();
    return () => observer.disconnect();
  }, [canExpand]);
  const visibleImages = expanded ? images : images.slice(0, visibleCount);

  return (
    <div ref={containerRef} data-user-message-images="true" className={`peer/user-bubble w-full max-w-[768px] ${className}`}>
      <div className={`flex gap-2 ${expanded ? 'flex-wrap justify-start' : 'justify-end'}`}>
        {visibleImages.map((image, index) => {
          const source = `data:${image.mimeType};base64,${image.base64Data}`;
          return (
            <button
              key={`${index}-${image.name}`}
              type="button"
              onClick={() => { void handlePreviewImage(image); }}
              title={image.name}
              className={`flex h-12 w-[186px] min-w-0 max-w-full items-center gap-2.5 rounded-lg bg-[#F5F5F5] px-2.5 text-left text-[13px] font-normal leading-5 text-[#3D3D3D] dark:bg-surface-raised dark:text-foreground ${expanded ? 'shrink-0' : ''}`}
            >
              <LazyThumbnail src={source} alt="" className="h-8 w-8 shrink-0 rounded-lg border border-black/[0.08] object-cover dark:border-border" />
              <span className="w-[115px] min-w-0 truncate">{image.name}</span>
            </button>
          );
        })}
        {canExpand && (
          <button
            ref={toggleRef}
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(current => !current)}
            className="flex h-12 shrink-0 items-center justify-center gap-1 rounded-lg bg-[#F5F5F5] px-4 text-[13px] font-normal leading-5 text-[#3D3D3D] dark:bg-surface-raised dark:text-foreground"
          >
            {i18nService.t(expanded ? 'coworkCollapseAllImages' : 'coworkExpandAllImages')}
            <i className={`iconfont icon-NC_icon_jiantouxia inline-flex h-4 w-4 items-center justify-center leading-none text-[#797979] ${expanded ? 'rotate-180' : ''}`} style={{ fontSize: 16 }} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
};

export default UserMessageImages;
