import React, { useLayoutEffect, useRef, useState } from 'react';

import { i18nService } from '../../services/i18n';

export default function WorkshopCategoryStrip({ children }: { children: React.ReactNode }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  const updateEdges = () => {
    const element = scrollRef.current;
    if (!element) return;
    setEdges({ left: element.scrollLeft > 1, right: element.scrollLeft + element.clientWidth < element.scrollWidth - 1 });
  };

  useLayoutEffect(() => {
    const observer = new ResizeObserver(updateEdges);
    if (scrollRef.current) observer.observe(scrollRef.current);
    if (contentRef.current) observer.observe(contentRef.current);
    updateEdges();
    return () => observer.disconnect();
  }, []);

  const scroll = (distance: number) => scrollRef.current?.scrollBy({
    left: distance,
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  });

  return (
    <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border px-6 pb-3 pt-1">
      {edges.left && (
        <button type="button" onClick={() => scroll(-180)} aria-label={i18nService.t('workshopPreviousCategories')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface text-[#585858] hover:bg-surface-raised">
          <i className="iconfont icon-NC_icon_jiantouzuo text-[14px] leading-none" aria-hidden="true" />
        </button>
      )}
      <div ref={scrollRef} onScroll={updateEdges} className="scrollbar-hidden min-w-0 flex-1 overflow-x-auto" style={{
        maskImage: `linear-gradient(to right, ${edges.left ? 'transparent, black 40px' : 'black'}, ${edges.right ? 'black calc(100% - 40px), transparent' : 'black'})`,
      }}>
        <div ref={contentRef} className="flex w-max items-center gap-2">{children}</div>
      </div>
      {edges.right && (
        <button type="button" onClick={() => scroll(180)} aria-label={i18nService.t('workshopNextCategories')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface text-[#585858] hover:bg-surface-raised">
          <i className="iconfont icon-NC_icon_jiantouyou text-[14px] leading-none" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
