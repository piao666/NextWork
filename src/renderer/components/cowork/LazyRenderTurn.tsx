import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { probeScrollJitterThrottled } from './scrollJitterProbe';

/**
 * LazyRenderTurn — Viewport-based lazy rendering wrapper for conversation turns.
 *
 * Renders a lightweight placeholder when the turn is far from the viewport,
 * and renders the actual content when it enters (or is near) the viewport.
 * Once rendered, keeps a cached height so the placeholder matches the real size.
 *
 * This dramatically reduces DOM node count and React reconciliation work
 * for long conversations (200+ turns).
 */

interface LazyRenderTurnProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Unique key for height cache */
  turnId: string;
  /** Vertical margin around viewport to pre-render (px) */
  rootMargin?: number;
  /** Whether this turn should always be rendered (e.g. last turn during streaming) */
  alwaysRender?: boolean;
  children: React.ReactNode;
}

// Global height cache survives re-renders — keyed by turnId
const heightCache = new Map<string, number>();

/**
 * 「从未渲染过」的 turn 需要给占位高度。原先固定 80px —— 而真实 turn 高度
 * 在 300~1800px，用户向上滚动时这些占位在视口上方展开，会把正在看的内容
 * 整体往下推（实测 1.5s 内 scrollHeight 涨了 1498px），这就是「滚动跳动」。
 * 改为用最近测到的真实高度中位数估算，把首次展开的误差压到最小。
 */
const DEFAULT_PLACEHOLDER_HEIGHT = 80;
/** 低于该高度的测量值一律视为占位/空内容，不写进缓存（否则缓存被污染）。 */
const MIN_TRUSTED_HEIGHT = 24;
const MEASURED_HEIGHT_SAMPLES: number[] = [];
const MAX_HEIGHT_SAMPLES = 64;
/** 每次 clearHeightCache 自增，各实例据此重新冻结自己的占位估算值。 */
let heightCacheGeneration = 0;

const recordHeightSample = (h: number): void => {
  MEASURED_HEIGHT_SAMPLES.push(h);
  if (MEASURED_HEIGHT_SAMPLES.length > MAX_HEIGHT_SAMPLES) {
    MEASURED_HEIGHT_SAMPLES.shift();
  }
};

const getEstimatedHeight = (): number => {
  if (MEASURED_HEIGHT_SAMPLES.length === 0) return DEFAULT_PLACEHOLDER_HEIGHT;
  const sorted = [...MEASURED_HEIGHT_SAMPLES].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/** 向上找最近的可滚动祖先（补偿 scrollTop 用）。 */
const findScrollParent = (el: HTMLElement): HTMLElement | null => {
  let node: HTMLElement | null = el.parentElement;
  while (node) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
    node = node.parentElement;
  }
  return null;
};

const LazyRenderTurn: React.FC<LazyRenderTurnProps> = ({
  turnId,
  rootMargin = 600,
  alwaysRender = false,
  children,
  style,
  ...restProps
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isVisible, setIsVisible] = useState(alwaysRender);
  const shouldRender = isVisible || alwaysRender;
  const shouldRenderRef = useRef(shouldRender);
  const prevShouldRenderRef = useRef(shouldRender);
  const prevMeasuredHeightRef = useRef<number | null>(null);
  shouldRenderRef.current = shouldRender;

  const recordContentHeight = useCallback((height: number) => {
    if (!shouldRenderRef.current || height < MIN_TRUSTED_HEIGHT) return;
    prevMeasuredHeightRef.current = height;
    if (heightCache.get(turnId) === height) return;
    heightCache.set(turnId, height);
    recordHeightSample(height);
  }, [turnId]);

  // Observe intersection
  useEffect(() => {
    if (alwaysRender) {
      setIsVisible(true);
      return;
    }

    const el = containerRef.current;
    if (!el) return;

    let active = true;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!active) return;
        if (!entry.isIntersecting && shouldRenderRef.current) {
          recordContentHeight(el.getBoundingClientRect().height);
        }
        setIsVisible(entry.isIntersecting);
      },
      {
        root: findScrollParent(el),
        rootMargin: `${rootMargin}px 0px ${rootMargin}px 0px`,
      },
    );

    observer.observe(el);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [alwaysRender, rootMargin, recordContentHeight]);

  // Cache height when content is rendered
  // 注意这里卡的是 shouldRender 而不是 isVisible：alwaysRender 的尾部 turn
  // 可能从未进过 IntersectionObserver 的可见区，但它是真实内容，高度必须缓存。
  // 回调里再用 ref 拦一次 —— content→placeholder 的那一帧，DOM 已经换成占位，
  // 而 RO 的最后一次回调可能刚好排在这之后，会把占位高度写进缓存
  // （实测把 80px 写进缓存后，该 turn 每次滚过都跳 ±1467px）。
  useEffect(() => {
    if (!shouldRender) return;
    const el = containerRef.current;
    if (!el) return;

    let active = true;
    const ro = new ResizeObserver(() => {
      if (!active || !shouldRenderRef.current) return;
      recordContentHeight(el.getBoundingClientRect().height);
    });
    ro.observe(el, { box: 'border-box' });
    return () => {
      active = false;
      ro.disconnect();
    };
  }, [shouldRender, recordContentHeight]);

  const cachedHeight = heightCache.get(turnId);
  // 占位高度优先级：真实缓存 > 会话内已测中位数 > 80px 默认值。
  // 用估算值而不是恒定 80px，是为了让「视口上方从未渲染的 turn 首次展开」
  // 的高度差尽量小 —— 那正是向上滚动时整块内容被往下推的来源。
  // 估算值在首次挂载时冻结：样本会随滚动不断累积，若每次渲染重算，
  // 占位自身高度就会漂移，反而制造新的抖动。
  const frozenEstimateRef = useRef<{ height: number; generation: number } | null>(null);
  if (frozenEstimateRef.current === null || frozenEstimateRef.current.generation !== heightCacheGeneration) {
    frozenEstimateRef.current = { height: getEstimatedHeight(), generation: heightCacheGeneration };
  }
  const placeholderHeight = cachedHeight ?? frozenEstimateRef.current.height;

  // 探针 + 位移补偿。
  //
  // 症状：turn 在视口上方从占位（80px 或缓存值）展开成真实内容（300~1800px），
  // 高度差全部长在用户正在看的内容之上，整块被往下推 —— 这就是「向上滑动跳动」。
  // 浏览器原生的 overflow-anchor 在这里救不了：展开时占位的 DOM 子树被整棵换掉，
  // 锚点节点消失，锚定静默失效。
  //
  // 所以改成手动补偿，并且必须放在 useLayoutEffect 里（DOM 已更新、绘制之前），
  // 否则用户会先看到一帧跳动。规则：只有变化发生在视口上沿之上时才需要补偿，
  // 视口内的展开本来就是自然的文档流行为。
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const measured = rect.height;
    const flipped = prevShouldRenderRef.current !== shouldRender;
    const previousHeight = prevMeasuredHeightRef.current;
    const delta = previousHeight === null ? 0 : measured - previousHeight;

    let compensated = 0;
    if (flipped && previousHeight !== null && Math.abs(delta) > 1) {
      const scrollParent = findScrollParent(el);
      if (scrollParent) {
        const parentTop = scrollParent.getBoundingClientRect().top + scrollParent.clientTop;
        if (rect.top + previousHeight <= parentTop) {
          scrollParent.scrollTop += delta;
          compensated = delta;
        }
      }
    }

    // 只在「切换渲染态」或「高度变化超过 4px」时留痕，避免每帧刷屏。
    if (flipped || Math.abs(delta) > 4) {
      probeScrollJitterThrottled(
        'lazy-turn',
        () => `lazy-turn turnId=${turnId} render=${shouldRender ? 'content' : 'placeholder'} flipped=${flipped} cached=${cachedHeight ?? 'none'} measured=${Math.round(measured)} delta=${Math.round(delta)} compensated=${Math.round(compensated)} visible=${isVisible} always=${alwaysRender}`,
        120,
      );
    }
    prevShouldRenderRef.current = shouldRender;
    prevMeasuredHeightRef.current = measured;
    if (shouldRender) recordContentHeight(measured);
  }, [shouldRender, turnId, cachedHeight, isVisible, alwaysRender, recordContentHeight]);

  return (
    <div
      ref={containerRef}
      {...restProps}
      style={{
        ...style,
        // 占位期间用估算高度撑住：容器高度与内部占位块保持一致，
        // 避免切回内容时外层再跳一次。
        ...(!shouldRender
          ? { height: placeholderHeight, minHeight: placeholderHeight, boxSizing: 'border-box' }
          : undefined),
      }}
    >
      {shouldRender ? children : (
        <div
          style={{ height: placeholderHeight }}
          className="bg-background"
        />
      )}
    </div>
  );
};

export default LazyRenderTurn;

/** Clear all cached heights (e.g. when switching sessions) */
export const clearHeightCache = () => {
  heightCache.clear();
  MEASURED_HEIGHT_SAMPLES.length = 0;
  heightCacheGeneration += 1;
};
