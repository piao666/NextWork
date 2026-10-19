import React, { useCallback, useEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import type { Artifact } from '@/types/artifact';

interface ImageRendererProps {
  artifact: Artifact;
}

const t = (key: string) => i18nService.t(key);

const ImageRenderer: React.FC<ImageRendererProps> = ({ artifact }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [error, setError] = useState(false);

  const handleWheel = useCallback((e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setScale(prev => Math.max(0.1, Math.min(5, prev - e.deltaY * 0.001)));
    }
  }, []);

  const resetZoom = useCallback(() => setScale(1), []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [handleWheel]);

  if (!artifact.content) {
    return (
      <div className="flex items-center justify-center h-full text-muted text-sm">
        {t('artifactImageLoading')}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-full text-muted text-sm">
        {t('artifactImageLoadFailed')}
      </div>
    );
  }

  return (
    // 外层承担 padding 与滚动，内层保留确定高度（h-full），
    // 使 img 的 max-h-full 百分比能解析；若内层只给 min-h-full 则高度为 auto，
    // max-height 会退化成 none，图片按容器宽度等比放大后纵向溢出被裁掉。
    <div className="relative h-full w-full overflow-auto p-4" ref={containerRef}>
      <div
        className="flex h-full w-full items-center justify-center"
        style={{ transform: `scale(${scale})`, transformOrigin: 'center center' }}
      >
        <img
          src={artifact.content}
          alt={artifact.title}
          className="max-h-full max-w-full object-contain"
          onError={() => setError(true)}
        />
      </div>
      {scale !== 1 && (
        <button
          onClick={resetZoom}
          className="absolute bottom-3 right-3 px-2 py-1 text-xs rounded bg-surface text-secondary hover:bg-surface-hover"
        >
          {Math.round(scale * 100)}%
        </button>
      )}
    </div>
  );
};

export default ImageRenderer;
