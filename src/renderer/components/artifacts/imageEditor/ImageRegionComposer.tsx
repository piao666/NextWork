import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';

import type { ImageRegion } from '../../../../shared/imageEditing/types';
import { imageRegionComposerLayout } from './imageRegionComposerLayout';

interface ImageRegionComposerProps {
  region: ImageRegion;
  viewport: RefObject<HTMLDivElement>;
  stage: RefObject<HTMLDivElement>;
  insets: { top: number; bottom: number };
  children: ReactNode;
}

export default function ImageRegionComposer({ region, viewport, stage, insets, children }: ImageRegionComposerProps) {
  const container = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<ReturnType<typeof imageRegionComposerLayout>>();

  useLayoutEffect(() => {
    const element = container.current;
    const viewportElement = viewport.current;
    const stageElement = stage.current;
    if (!element || !viewportElement || !stageElement) return;

    const measure = () => {
      const bounds = viewportElement.getBoundingClientRect();
      const next = imageRegionComposerLayout(region, stageElement.getBoundingClientRect(), {
        left: bounds.left + viewportElement.clientLeft,
        top: bounds.top + viewportElement.clientTop,
        width: viewportElement.clientWidth,
        height: viewportElement.clientHeight,
      }, insets, element.offsetHeight);
      setLayout(current => current && current.left === next.left && current.top === next.top
        && current.width === next.width && current.maxHeight === next.maxHeight ? current : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(viewportElement);
    observer.observe(stageElement);
    viewportElement.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      viewportElement.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, [region, viewport, stage, insets]);

  return <div ref={container}
    onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
    className="absolute z-10 box-border w-72 cursor-auto overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface p-2 text-foreground shadow-popover"
    style={{ ...layout, visibility: layout ? 'visible' : 'hidden' }}>
    {children}
  </div>;
}
