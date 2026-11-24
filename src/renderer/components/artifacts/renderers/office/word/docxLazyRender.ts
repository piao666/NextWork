/**
 * 大 docx 的虚拟滚动/懒加载渲染（2026-11-23）。
 *
 * 背景：docx-preview 的渲染全程同步 —— 29,805 段一次渲完会把渲染主线程
 * 冻结数十秒（诊断包 2eb16678 + 本机复现：点「在应用内渲染」后界面完全
 * 无响应、会话切不动）。库的 breakPages 按 Word section 分页，大文档通常
 * 只有一个 section，救不了。
 *
 * 做法（只用公开 API，不碰库内部）：
 *   1. `parseAsync` 解析一次 —— XML→JS 对象数组，不产生 DOM；
 *   2. 把 body 子元素按 CHUNK_SIZE 切块，每块一个占位 div（预估高度撑住，
 *      滚动条位置从一开始就是对的，参考 LazyRenderTurn 的高度缓存思路）；
 *   3. IntersectionObserver 监听占位块：进入视口附近才把该块渲染成真实
 *      DOM（renderDocument 只渲这一块，毫秒级），滚出视口可选回收（默认
 *      保留，浏览器对离屏 DOM 的开销远小于重复渲染）；
 *   4. 渲染一个块让一帧 —— 界面全程可交互，会话随便切。
 *
 * 页结构依据：DocxPreview 的 CSS 本就依赖 `.docx-container section.docx-preview`
 * 选择器（页元素是渲染输出的稳定契约）；分页/页码由既有的 repaginateDocx
 * 在全部块渲染完成后统一重排。
 *
 * ⚠️ 依赖 `documentPart.body.children` 这一文档对象形状（当前
 * docx-preview@0.3.x 实测）。形状对不上时 renderDocxLazy 抛错，调用方
 * 退回 renderAsync 一次性渲染（行为同旧版，不会更糟）。
 */

import { parseAsync, renderDocument } from 'docx-preview';

import { docDiagEvent, docDiagStart } from '../docDiag';

/** 每块渲染的 body 子元素数（段落/表格）。块小则首批更快出画面。 */
export const DOCX_LAZY_CHUNK_SIZE = 200;
/** 占位块外预渲染的范围（px）。 */
const PRERENDER_MARGIN_PX = 1200;
/** 未知块高度的初始预估（px/块）。按已渲块实测中位数滚动更新。 */
const INITIAL_CHUNK_HEIGHT_PX = 4000;
/** 块渲染后让出一帧（ms）。 */
const YIELD_MS = 16;
/** 滚动防抖：停止滚动该时长后恢复渲染（ms）。 */
const SCROLL_SETTLE_MS = 250;
/** 等待滚动停稳时的轮询间隔（ms）。 */
const SCROLL_POLL_MS = 60;

export interface LazyDocxRenderResult {
  wordDocument: unknown;
  /** 实际挂载的块数（懒加载：只算渲染过的）。 */
  renderedChunks: number;
  totalChunks: number;
  totalMs: number;
}

interface BodyLike {
  children: unknown[];
}

const yieldToUI = (): Promise<void> => new Promise(resolve => setTimeout(resolve, YIELD_MS));

const resolveBodyChildren = (wordDocument: unknown): unknown[] => {
  const body = (wordDocument as { documentPart?: { body?: BodyLike } })?.documentPart?.body;
  if (!body || !Array.isArray(body.children)) {
    throw new Error('docx-preview document shape mismatch: documentPart.body.children is not an array');
  }
  return body.children;
};

/** 页选择器与 DocxPreview 的 CSS 契约一致（section.docx-preview）。 */
const PAGE_SELECTOR = 'section.docx-preview';

interface ChunkEntry {
  index: number;
  placeholder: HTMLElement;
  rendered: boolean;
}

/**
 * 懒加载渲染 docx。签名与 renderAsync 兼容，带 onChunk 进度回调
 * （挂载块数/总块数）。返回后占位块仍由返回的 controller 管理 ——
 * 组件卸载时必须调用 controller.dispose() 断开 observer。
 */
export interface LazyDocxController {
  /** 等待全部块渲染完成（滚动到末尾也行；不滚则只渲视口附近）。 */
  renderAll: () => Promise<void>;
  dispose: () => void;
}

export interface RenderDocxLazyResult extends LazyDocxLazyMeta {
  controller: LazyDocxController;
}

export interface LazyDocxLazyMeta extends LazyDocxRenderResult {}

export interface RenderDocxLazyOptions {
  onChunk?: (mounted: number, total: number) => void;
  /** 宿主取消（effect 重跑/卸载）：渲染循环每次迭代都检查，命中即停。 */
  shouldAbort?: () => boolean;
}

export async function renderDocxLazy(
  data: ArrayBuffer,
  container: HTMLElement,
  options: Record<string, unknown>,
  lazyOptions: RenderDocxLazyOptions = {},
): Promise<RenderDocxLazyResult> {
  const { onChunk, shouldAbort } = lazyOptions;
  const aborted = (): boolean => disposed || Boolean(shouldAbort?.());
  const parseStage = docDiagStart('docx-lazy parse', data.byteLength);
  const wordDocument = await parseAsync(data, options);
  const allChildren = resolveBodyChildren(wordDocument);
  parseStage.end({ elements: allChildren.length });

  container.innerHTML = '';
  const total = allChildren.length;
  const totalChunks = Math.max(1, Math.ceil(total / DOCX_LAZY_CHUNK_SIZE));
  if (total === 0) {
    const controller: LazyDocxController = { renderAll: async () => undefined, dispose: () => undefined };
    return { wordDocument, renderedChunks: 0, totalChunks: 0, totalMs: 0, controller };
  }
  docDiagEvent('docx-lazy plan', { elements: total, chunks: totalChunks });

  const startedAt = performance.now();
  // 共享样式宿主：renderDocument 每次都会清空 styleContainer 再重写，
  // 共享同一个 div 即可保证后续块的页也有样式（2026-11-24：此前每块把
  // 样式渲进临时容器又随临时容器丢弃，第 2 块起样式丢失）。
  const styleHost = container.ownerDocument.createElement('div');
  styleHost.className = 'docx-lazy-style-host';
  container.appendChild(styleHost);
  const body = (wordDocument as { documentPart: { body: BodyLike } }).documentPart.body;
  const entries: ChunkEntry[] = [];
  const measuredHeights: number[] = [];

  // 布局：块占位 div 依次挂在容器里，撑起预估总高度。
  const estimatedChunkHeight = (): number => {
    if (measuredHeights.length === 0) return INITIAL_CHUNK_HEIGHT_PX;
    const sorted = [...measuredHeights].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };

  for (let i = 0; i < totalChunks; i++) {
    const placeholder = container.ownerDocument.createElement('div');
    placeholder.className = 'docx-lazy-chunk-placeholder';
    placeholder.style.minHeight = `${estimatedChunkHeight()}px`;
    placeholder.style.width = '100%';
    placeholder.dataset.chunkIndex = String(i);
    container.appendChild(placeholder);
    entries.push({ index: i, placeholder, rendered: false });
  }

  let mountedCount = 0;
  let disposed = false;
  let renderAllWaiters: Array<() => void> = [];

  // 滚动防抖：用户拖动滚动条扫过整篇文档时，占位块会成片进入视口；若边拖
  // 边渲染，块渲染（每块几十 ms 的同步 DOM 构建）会和滚动互相打架。停稳
  // （SCROLL_SETTLE_MS 内无滚动事件）后再继续渲染。
  const scrollRoot = container.closest('.overflow-auto');
  let scrolling = false;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  const onScroll = (): void => {
    scrolling = true;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { scrolling = false; }, SCROLL_SETTLE_MS);
  };
  scrollRoot?.addEventListener('scroll', onScroll, { passive: true, capture: true });
  const waitForScrollSettle = async (): Promise<void> => {
    while (scrolling && !disposed) {
      await new Promise(resolve => setTimeout(resolve, SCROLL_POLL_MS));
    }
  };

  const renderChunk = async (entry: ChunkEntry): Promise<void> => {
    if (entry.rendered || aborted()) return;
    // 先占位防重复入队，等滚动停稳再渲（拖动中不渲）。
    entry.rendered = true;
    await waitForScrollSettle();
    if (aborted()) return;
    const slice = allChildren.slice(
      entry.index * DOCX_LAZY_CHUNK_SIZE,
      (entry.index + 1) * DOCX_LAZY_CHUNK_SIZE,
    );
    const originalChildren = body.children;
    body.children = slice;
    try {
      const temp = container.ownerDocument.createElement('div');
      await renderDocument(wordDocument, temp, styleHost, options);
      // 用真实渲染结果替换占位（页元素自包含；样式重复输出留在 temp，不搬）。
      const pages = Array.from(temp.querySelectorAll(PAGE_SELECTOR));
      const frag = container.ownerDocument.createDocumentFragment();
      for (const page of pages) frag.appendChild(page);
      entry.placeholder.replaceWith(frag);
      measuredHeights.push(pages.reduce((sum, p) => sum + (p as HTMLElement).offsetHeight, 0));
    } finally {
      body.children = originalChildren;
    }
    mountedCount++;
    onChunk?.(mountedCount, totalChunks);
  };

  const observer = new IntersectionObserver(
    (observed) => {
      for (const item of observed) {
        if (!item.isIntersecting) continue;
        const index = Number((item.target as HTMLElement).dataset.chunkIndex);
        const entry = entries[index];
        if (entry && !entry.rendered && !aborted()) {
          void renderChunk(entry).then(() => {
            if (mountedCount === totalChunks) {
              const waiters = renderAllWaiters;
              renderAllWaiters = [];
              waiters.forEach(w => w());
            }
          });
        }
      }
    },
    { root: container.closest('.overflow-auto') ?? null, rootMargin: `${PRERENDER_MARGIN_PX}px 0px ${PRERENDER_MARGIN_PX}px 0px` },
  );
  for (const entry of entries) observer.observe(entry.placeholder);

  const controller: LazyDocxController = {
    /**
     * 补齐所有未渲块。⚠️ 必须串行 + 每块让一帧：renderDocument 内部几乎
     * 全同步，若把所有块一起塞进 microtask 队列（void renderChunk(...) 循环），
     * 150 块的同步渲染会连续占死主线程 —— 等于换了个姿势全量冻结
     * （2026-11-23 实测卡死现场：lazy-render-all start 之后 UI 死寂）。
     */
    renderAll: async () => {
      for (const entry of entries) {
        if (aborted()) return;
        if (!entry.rendered) {
          await renderChunk(entry);
          await yieldToUI();
        }
      }
      const waiters = renderAllWaiters;
      renderAllWaiters = [];
      waiters.forEach(w => w());
    },
    dispose: () => {
      disposed = true;
      observer.disconnect();
      scrollRoot?.removeEventListener('scroll', onScroll, { capture: true } as EventListenerOptions);
      clearTimeout(settleTimer);
    },
  };

  return {
    wordDocument,
    renderedChunks: mountedCount,
    totalChunks,
    totalMs: Math.round(performance.now() - startedAt),
    controller,
  };
}

/** 让一个块渲染完让一帧的工具（renderChunk 内部节奏由 observer 驱动，这里导出给测试用）。 */
export const _yieldToUIForTest = yieldToUI;