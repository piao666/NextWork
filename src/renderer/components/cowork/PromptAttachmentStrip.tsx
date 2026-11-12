import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import { type MouseEventHandler, type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react';

import { i18nService } from '../../services/i18n';

export default function PromptAttachmentStrip({ children, onMouseDown }: {
  children: ReactNode;
  onMouseDown: MouseEventHandler<HTMLDivElement>;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const updateEdges = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const left = element.scrollLeft > 1;
    const right = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
    setEdges(current => current.left === left && current.right === right ? current : { left, right });
  }, []);

  useLayoutEffect(() => {
    updateEdges();
    const observer = new ResizeObserver(updateEdges);
    if (scrollRef.current) observer.observe(scrollRef.current);
    return () => observer.disconnect();
  }, [children, updateEdges]);

  return <div className="relative px-[17px] pt-[13px]" data-prompt-attachment-strip="true">
    <div ref={scrollRef} onScroll={updateEdges} onMouseDown={onMouseDown}
      className="scrollbar-hidden flex cursor-text gap-2 overflow-x-auto pb-1 pr-2 pt-1">
      {children}
    </div>
    {edges.left && <div className="pointer-events-none absolute bottom-1 left-[17px] top-[17px] flex w-[54px] items-center bg-gradient-to-r from-white from-50% to-transparent dark:from-surface">
      <button type="button" aria-label={i18nService.t('coworkPreviousAttachments')}
        className="pointer-events-auto flex h-8 w-8 items-center justify-center rounded-lg text-[#181818] hover:bg-[rgba(225,227,232,0.5)] dark:text-foreground dark:hover:bg-surface-raised"
        onClick={() => scrollRef.current?.scrollBy({ left: -194, behavior: 'smooth' })}>
        <ChevronLeftIcon className="h-3.5 w-3.5" />
      </button>
    </div>}
    {edges.right && <div className="pointer-events-none absolute bottom-1 right-[17px] top-[17px] flex w-[54px] items-center justify-end bg-gradient-to-l from-white from-50% to-transparent dark:from-surface">
      <button type="button" aria-label={i18nService.t('coworkNextAttachments')}
        className="pointer-events-auto flex h-8 w-8 items-center justify-center rounded-lg text-[#181818] hover:bg-[rgba(225,227,232,0.5)] dark:text-foreground dark:hover:bg-surface-raised"
        onClick={() => scrollRef.current?.scrollBy({ left: 194, behavior: 'smooth' })}>
        <ChevronRightIcon className="h-3.5 w-3.5" />
      </button>
    </div>}
  </div>;
}
