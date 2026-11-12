import React, { useLayoutEffect, useRef, useState } from 'react';

import { i18nService } from '../../services/i18n';
import type { CoworkImageAttachment } from '../../types/cowork';
import type { ImagePreviewSource } from './ImagePreviewModal';

export function getCollapsedImageCount(width: number, total: number, toggleWidth = 104): number {
  if (total <= 3 && total * 194 - 8 <= width) return total;
  return Math.min(total, 3, Math.max(1, Math.floor((width - toggleWidth) / 194)));
}

interface UserMessageImagesProps {
  images: Pick<CoworkImageAttachment, 'name' | 'mimeType' | 'base64Data'>[];
  onPreview: (image: ImagePreviewSource) => void;
  className?: string;
}

const UserMessageImages: React.FC<UserMessageImagesProps> = ({ images, onPreview, className = '' }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [width, setWidth] = useState(768);
  const [toggleWidth, setToggleWidth] = useState(104);
  const [expanded, setExpanded] = useState(false);
  const visibleCount = getCollapsedImageCount(width, images.length, toggleWidth);
  const canExpand = visibleCount < images.length;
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
              onClick={() => onPreview({ src: source, name: image.name, alt: image.name })}
              title={image.name}
              className={`flex h-12 w-[186px] min-w-0 max-w-full items-center gap-2.5 rounded-lg bg-[#F5F5F5] px-2.5 text-left text-[13px] font-normal leading-5 text-[#3D3D3D] dark:bg-surface-raised dark:text-foreground ${expanded ? 'shrink-0' : ''}`}
            >
              <img src={source} alt="" draggable={false} className="h-8 w-8 shrink-0 rounded-lg border border-black/[0.08] object-cover dark:border-border" />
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
