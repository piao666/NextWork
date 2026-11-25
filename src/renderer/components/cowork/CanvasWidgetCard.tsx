import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  injectWidgetBaseline,
  readSvgWidgetAspect,
  readWidgetThemeTokens,
  resolveWidgetColorScheme,
  WIDGET_THEME_EVENT,
} from './canvasWidgetBaseline';
import type { CanvasWidgetPayload } from './messageDisplayUtils';

interface CanvasWidgetCardProps {
  payload: CanvasWidgetPayload;
  /** 折叠后再展开时不重新拉取文档（列表内同 URL 的卡片实例可能被复用）。 */
  defaultExpanded?: boolean;
}

/** 引擎侧上报高度的消息类型（`openclaw/src/canvas/wrap.ts` 的 sizeReporter）。 */
const WIDGET_SIZE_MESSAGE = 'openclaw:widget-size';
/** 引擎侧主题令牌消息类型（`wrap.ts` 的 themeBridge）。 */
const WIDGET_THEME_MESSAGE = 'openclaw:widget-theme';

const DEFAULT_HEIGHT = 320;
const MIN_HEIGHT = 160;
/**
 * 纵向单列的流程图（`viewBox="0 0 520 980"` 这类）在撑满宽度后高度会到 1500 以上。
 * 上限压到 1200 会让长流程被截断，而设计规范明确鼓励「步骤多就拉高」，所以放到 2400。
 */
const MAX_HEIGHT = 2400;
/** viewBox 估算高度的余量：字体度量 / 子像素取整的误差，宁可多 4px 不出滚动条。 */
const SVG_ESTIMATE_SLACK_PX = 4;

/**
 * 内联 Widget 宿主。
 *
 * 主进程用 gateway 凭证取回 Canvas 文档，这里把 HTML 交给沙箱 iframe 渲染。
 * `allow-same-origin` 刻意不带：widget 代码留在 opaque origin，读不到父页面 DOM。
 *
 * 与引擎的官方宿主相比，这里补了三件引擎已经准备好、但客户端此前没接的事：
 *  1. 消费 `openclaw:widget-size` —— 引擎一直在上报内容高度，卡片却写死 320，
 *     内容一高就被裁切或出内部滚动条。
 *  2. 把应用主题令牌推给 `openclaw:widget-theme` —— 否则 iframe 只能读到操作系统
 *     配色，与应用内 12 套主题脱节。
 *  3. 注入宿主基线样式 —— 设计规范用的 `--color-*` 别名与 `.sr-only` 引擎都没有。
 */
const CanvasWidgetCard: React.FC<CanvasWidgetCardProps> = ({
  payload,
  defaultExpanded = true,
}) => {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isExpanded, setIsExpanded] = useState(defaultExpanded);
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const cowork = window.electron?.cowork;
    if (!cowork?.fetchCanvasDocumentHtml) {
      setError('Canvas document API unavailable');
      return () => { cancelled = true; };
    }

    setHtml(null);
    setError(null);
    setContentHeight(null);
    void cowork.fetchCanvasDocumentHtml(payload.url)
      .then((result) => {
        if (cancelled) return;
        if (result.success && result.html) {
          setHtml(injectWidgetBaseline(result.html));
        } else {
          setError(result.error ?? 'Failed to load canvas document');
        }
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(reason instanceof Error ? reason.message : 'Failed to load canvas document');
      });

    return () => { cancelled = true; };
  }, [payload.url]);

  /**
   * 2026-11-19（测试包现场，日志 282 条 CSP 拦截）：srcdoc iframe **继承父文档的
   * header CSP**，而主进程给生产/测试包注入的是 `script-src 'self'`（无
   * unsafe-inline）——widget 文档里所有内联 `<script>` 全被拦：交互计数器的按钮
   * 点不了，引擎注入的 sizeReporter / themeBridge 也全静默失效（高度自适应、主题
   * 推送一直是坏的，图表类无脚本看不出来）。dev 模式 CSP 带 'unsafe-inline' 所以正常。
   *
   * blob: URL 走不通：它同样继承创建者的 CSP，且打包版 `frame-src` 不放行 blob:。
   *
   * 修法：交给主进程本地预览服务（127.0.0.1）以 http 文档托管。http 文档不继承
   * 父 CSP，主进程对该服务跳过 CSP 注入，`frame-src` 本就放行 `http://127.0.0.1:*`；
   * 文档自带的 meta CSP（default-src 'none'、connect-src 'none'）照常生效。
   * sandbox 仍只有 `allow-scripts`（无 allow-same-origin），widget 代码留在
   * opaque origin，读不到父页面 DOM。托管失败或 API 不可用时回退 srcdoc。
   */
  const [hosted, setHosted] = useState<{ url: string } | { srcDoc: string } | null>(null);

  useEffect(() => {
    if (!html) {
      setHosted(null);
      return undefined;
    }
    let cancelled = false;
    let sessionId: string | null = null;
    const cowork = window.electron?.cowork;
    if (!cowork?.hostCanvasDocument) {
      setHosted({ srcDoc: html });
      return undefined;
    }
    setHosted(null);
    void cowork.hostCanvasDocument(html)
      .then((result) => {
        if (result.success && result.sessionId) sessionId = result.sessionId;
        if (cancelled) {
          if (sessionId) void cowork.releaseCanvasDocument?.(sessionId);
          return;
        }
        setHosted(result.success && result.url ? { url: result.url } : { srcDoc: html });
      })
      .catch(() => {
        if (!cancelled) setHosted({ srcDoc: html });
      });
    return () => {
      cancelled = true;
      if (sessionId) void cowork.releaseCanvasDocument?.(sessionId);
    };
  }, [html]);

  /**
   * 纯 SVG widget 的静态高度估算：脚本被拦 / 尚未上报时，按根 SVG 的 viewBox
   * 与实际可用宽度算出显示高度，不依赖模型写的 `[embed height]`（模型不知道
   * 卡片宽度，常写大一截，底部留白）。
   */
  const svgAspect = useMemo(() => (html ? readSvgWidgetAspect(html) : null), [html]);
  const [frameWidth, setFrameWidth] = useState<number | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = bodyRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width && width > 0) setFrameWidth(width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [isExpanded]);

  /** 引擎的 themeBridge 只认父页面发来的令牌，这里在加载完成和主题切换时各推一次。 */
  const pushTheme = useCallback(() => {
    const frame = frameRef.current;
    const target = frame?.contentWindow;
    if (!target) return;
    const tokens = readWidgetThemeTokens();
    if (!Object.keys(tokens).length) return;
    target.postMessage(
      {
        type: WIDGET_THEME_MESSAGE,
        tokens,
        mode: resolveWidgetColorScheme(),
      },
      '*',
    );
  }, []);

  useEffect(() => {
    if (!html) return undefined;
    pushTheme();
    window.addEventListener(WIDGET_THEME_EVENT, pushTheme);
    return () => window.removeEventListener(WIDGET_THEME_EVENT, pushTheme);
  }, [html, pushTheme]);

  /**
   * 引擎的 sizeReporter 用 `postMessage` 上报内容高度。必须校验 `event.source`
   * 是当前 iframe：页面上可能存在多张卡片，不校验会互相串高度。
   */
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const data = event.data as { type?: unknown; height?: unknown } | null;
      if (!data || data.type !== WIDGET_SIZE_MESSAGE) return;
      const height = typeof data.height === 'number' ? data.height : Number(data.height);
      if (!Number.isFinite(height) || height <= 0) return;
      setContentHeight(Math.min(Math.max(Math.ceil(height), MIN_HEIGHT), MAX_HEIGHT));
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  /**
   * 高度优先级：引擎上报值 → 纯 SVG 按 viewBox 估算 → `[embed height]` /
   * `presentation.preferredHeight` → 默认值。上报值到达前先用估算 / 声明值占位。
   */
  const height = useMemo(() => {
    const clamp = (value: number) => Math.min(Math.max(Math.ceil(value), MIN_HEIGHT), MAX_HEIGHT);
    if (contentHeight != null) return contentHeight;
    if (svgAspect && frameWidth) {
      const displayWidth = Math.min(frameWidth, svgAspect.width);
      return clamp(displayWidth * (svgAspect.height / svgAspect.width) + SVG_ESTIMATE_SLACK_PX);
    }
    const declared = payload.preferredHeight;
    if (typeof declared === 'number' && Number.isFinite(declared)) {
      return clamp(declared);
    }
    return DEFAULT_HEIGHT;
  }, [contentHeight, svgAspect, frameWidth, payload.preferredHeight]);

  const title = payload.title || payload.viewId || 'Widget';
  const headerLabel = payload.title || '可视化';

  return (
    <div className="w-full overflow-hidden rounded-xl border border-border bg-background">
      <button
        type="button"
        onClick={() => setIsExpanded((previous) => !previous)}
        aria-expanded={isExpanded}
        className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-muted transition-colors hover:text-foreground"
      >
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className={`h-3.5 w-3.5 shrink-0 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
        >
          <path
            d="M6 3.5L10.5 8L6 12.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="truncate">{headerLabel}</span>
      </button>
      {isExpanded ? (
        <div ref={bodyRef} className="px-0 pb-0" style={{ height }}>
          {error ? (
            <div className="flex h-full items-center justify-center px-4 text-sm text-muted">
              {error}
            </div>
          ) : hosted ? (
            <iframe
              ref={frameRef}
              {...('url' in hosted ? { src: hosted.url } : { srcDoc: hosted.srcDoc })}
              onLoad={pushTheme}
              className="h-full w-full border-0"
              sandbox="allow-scripts"
              title={title}
            />
          ) : (
            <div className="h-full w-full animate-pulse bg-surface-raised" />
          )}
        </div>
      ) : null}
    </div>
  );
};

export default CanvasWidgetCard;
