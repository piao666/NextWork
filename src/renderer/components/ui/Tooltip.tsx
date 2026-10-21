import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export const TooltipPosition = {
  Top: 'top',
  Bottom: 'bottom',
} as const;
export type TooltipPosition = typeof TooltipPosition[keyof typeof TooltipPosition];

export const TooltipAlign = {
  Start: 'start',
  Center: 'center',
  End: 'end',
} as const;
export type TooltipAlign = typeof TooltipAlign[keyof typeof TooltipAlign];

export function getTooltipCoordinates(
  anchor: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width'>,
  tooltip: Pick<DOMRect, 'width' | 'height'>,
  viewport: { width: number; height: number },
  position: TooltipPosition,
  align: TooltipAlign,
): { left: number; top: number } {
  const gap = 8;
  const left = align === TooltipAlign.Start
    ? anchor.left
    : align === TooltipAlign.End
      ? anchor.right - tooltip.width
      : anchor.left + (anchor.width - tooltip.width) / 2;
  const above = anchor.top - tooltip.height - gap;
  const below = anchor.bottom + gap;
  const preferred = position === TooltipPosition.Top ? above : below;
  const alternative = position === TooltipPosition.Top ? below : above;
  const fits = (top: number) => top >= gap && top + tooltip.height <= viewport.height - gap;
  const top = fits(preferred) ? preferred : fits(alternative) ? alternative : preferred;
  return {
    left: Math.max(gap, Math.min(left, viewport.width - tooltip.width - gap)),
    top: Math.max(gap, Math.min(top, viewport.height - tooltip.height - gap)),
  };
}

interface TooltipProps {
  content: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  /** 气泡本身的额外类，可覆盖背景色（默认 bg-surface-overlay 毛玻璃） */
  contentClassName?: string;
  position?: TooltipPosition;
  align?: TooltipAlign;
  delay?: number;
  maxWidth?: string;
  disabled?: boolean;
  multiline?: boolean;
  portal?: boolean;
}

const Tooltip: React.FC<TooltipProps> = ({
  content,
  children,
  className = '',
  contentClassName = '',
  position = TooltipPosition.Bottom,
  align = TooltipAlign.Center,
  delay = 400,
  maxWidth = '18rem',
  disabled = false,
  multiline = false,
  portal = false,
}) => {
  const [isVisible, setIsVisible] = useState(false);
  const [coordinates, setCoordinates] = useState({ left: 0, top: 0 });
  const anchorRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);

  const positionClassName = position === TooltipPosition.Top
    ? 'bottom-full mb-2'
    : 'top-full mt-2';
  const alignClassName = align === TooltipAlign.Start
    ? 'left-0'
    : align === TooltipAlign.End
      ? 'right-0'
      : 'left-1/2 -translate-x-1/2';

  const showTooltip = useCallback(() => {
    if (disabled) return;
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
    }
    timeoutRef.current = setTimeout(() => {
      timeoutRef.current = null;
      setIsVisible(true);
    }, delay);
  }, [delay, disabled]);

  const hideTooltip = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    setIsVisible(false);
  }, []);

  useEffect(() => {
    if (disabled) {
      hideTooltip();
    }
  }, [disabled, hideTooltip]);

  useEffect(() => () => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
    }
  }, []);

  useLayoutEffect(() => {
    if (!portal || !isVisible) return;
    const updatePosition = () => {
      if (!anchorRef.current || !tooltipRef.current) return;
      setCoordinates(getTooltipCoordinates(
        anchorRef.current.getBoundingClientRect(),
        tooltipRef.current.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
        position,
        align,
      ));
    };
    updatePosition();
    const observer = new ResizeObserver(updatePosition);
    if (anchorRef.current) observer.observe(anchorRef.current);
    if (tooltipRef.current) observer.observe(tooltipRef.current);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', hideTooltip, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', hideTooltip, true);
    };
  }, [portal, isVisible, position, align, content, hideTooltip]);

  const tooltip = isVisible && content ? (
    <div
      ref={tooltipRef}
      role="tooltip"
      style={portal ? { maxWidth: `min(${maxWidth}, calc(100vw - 16px))`, ...coordinates } : { maxWidth }}
      className={`${portal ? 'fixed z-[10000]' : 'absolute z-[100]'} pointer-events-none rounded-md border border-border
        px-2 py-1 text-[11px] leading-4 shadow-lg
        ${contentClassName || 'bg-surface-overlay text-foreground backdrop-blur-sm'}
        ${multiline ? 'w-max whitespace-pre-wrap break-words text-left' : 'whitespace-nowrap'}
        ${portal ? '' : `${positionClassName} ${alignClassName}`}`}
    >
      {content}
    </div>
  ) : null;

  return (
    <div
      ref={anchorRef}
      className={`relative ${className}`}
      onMouseEnter={showTooltip}
      onMouseLeave={hideTooltip}
      onFocusCapture={showTooltip}
      onBlurCapture={hideTooltip}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') {
          hideTooltip();
        }
      }}
    >
      {children}
      {tooltip && (portal ? createPortal(tooltip, document.body) : tooltip)}
    </div>
  );
};

export default Tooltip;
