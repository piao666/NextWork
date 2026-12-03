/**
 * Freeze the charts pptx-preview draws into static SVG markup for the share
 * snapshot.
 *
 * pptx-preview renders every chart as an empty `.chart-node` div and only fills
 * it later: `echarts.init(node, null, { renderer: 'svg' })` + `setOption()` run
 * inside a `setTimeout(0)`, after `preview()` has already resolved. On top of
 * that, ECharts plays its ~1s entry animation (line clip-path sweeping in, bars
 * growing), so even a snapshot taken right after that tick would capture a
 * half-drawn chart. Serializing `innerHTML` straight after `preview()` therefore
 * shipped empty chart boxes — the shared page showed KPIs and titles but no
 * charts.
 *
 * The fix: wait until each chart node has its ECharts instance, read the
 * instance's option back, and re-render it once through a server-side-rendering
 * (SSR) instance with animation disabled. That yields the final frame as a
 * self-contained SVG string, independent of how far the live animation got.
 *
 * pptx-preview does `import * as echarts from 'echarts'`; we import the same
 * specifier, and the bundler emits a single echarts chunk (one `instances`
 * registry), so `getInstanceByDom` sees the instances pptx-preview created. If
 * that ever stops holding (e.g. a dependency upgrade duplicates echarts), the
 * fallback waits out the animation and keeps the live SVG instead.
 */

type EChartsModule = typeof import('echarts');
type EChartsInstance = ReturnType<EChartsModule['init']>;

const PPTX_CHART_NODE_SELECTOR = '.chart-node';
const CHART_INIT_POLL_INTERVAL_MS = 30;
// pptx-preview schedules one setTimeout(0) per chart; this only has to outlast
// a busy renderer, not a real network wait.
const DEFAULT_CHART_INIT_TIMEOUT_MS = 3000;
// ECharts' default entry animation is 1000ms (plus per-item delays on some
// series). Only used on the fallback path where we cannot re-render ourselves.
const DEFAULT_CHART_ANIMATION_SETTLE_MS = 1500;

export interface PptxChartFreezeOptions {
  /** Validate/clean a chart SVG before it goes into the snapshot; null rejects it. */
  sanitizeSvg: (svg: string) => string | null;
  initTimeoutMs?: number;
  animationSettleMs?: number;
}

export interface PptxChartFreezeResult {
  /** Chart nodes found in the rendered slides. */
  total: number;
  /** Re-rendered from the ECharts option (final frame, no animation). */
  rerendered: number;
  /** Kept the live SVG after waiting out the animation (no instance found). */
  keptLive: number;
  /** Nothing usable could be produced; the node was emptied. */
  failed: number;
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function hasLiveChart(echarts: EChartsModule, node: HTMLElement): boolean {
  return Boolean(echarts.getInstanceByDom(node)) || Boolean(node.querySelector('svg'));
}

async function waitForChartNodes(
  echarts: EChartsModule,
  nodes: HTMLElement[],
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  // Always yield at least one macrotask so pptx-preview's setTimeout(0) runs.
  await delay(0);
  while (!nodes.every(node => hasLiveChart(echarts, node)) && Date.now() < deadline) {
    await delay(CHART_INIT_POLL_INTERVAL_MS);
  }
}

function withoutAnimation(option: Record<string, unknown>): Record<string, unknown> {
  const series = option.series;
  return {
    ...option,
    animation: false,
    series: Array.isArray(series)
      ? series.map(item => (item && typeof item === 'object' ? { ...item, animation: false } : item))
      : series,
  };
}

function readNodeSize(node: HTMLElement, instance: EChartsInstance): { width: number; height: number } {
  const width = Math.round(parseFloat(node.style.width)) || instance.getWidth();
  const height = Math.round(parseFloat(node.style.height)) || instance.getHeight();
  return { width, height };
}

function renderFinalFrameSvg(echarts: EChartsModule, node: HTMLElement, instance: EChartsInstance): string | null {
  const { width, height } = readNodeSize(node, instance);
  if (!(width > 0) || !(height > 0)) return null;

  const option = instance.getOption() as Record<string, unknown>;
  const ssr = echarts.init(null, undefined, { renderer: 'svg', ssr: true, width, height });
  try {
    ssr.setOption(withoutAnimation(option), true);
    return ssr.renderToSVGString({ useViewBox: true });
  } finally {
    ssr.dispose();
  }
}

/**
 * Replace every pptx-preview chart node under `root` with its final-frame SVG.
 * Must run after `previewer.preview()` resolves and before the slides are
 * serialized.
 */
export async function freezePptxCharts(
  root: ParentNode,
  options: PptxChartFreezeOptions,
): Promise<PptxChartFreezeResult> {
  const nodes = Array.from(root.querySelectorAll<HTMLElement>(PPTX_CHART_NODE_SELECTOR));
  const result: PptxChartFreezeResult = { total: nodes.length, rerendered: 0, keptLive: 0, failed: 0 };
  if (nodes.length === 0) return result;

  const echarts = await import('echarts');
  await waitForChartNodes(echarts, nodes, options.initTimeoutMs ?? DEFAULT_CHART_INIT_TIMEOUT_MS);

  // Without an instance we cannot skip the animation, so let it finish once
  // (for all such nodes together) before copying the live SVG.
  if (nodes.some(node => !echarts.getInstanceByDom(node) && node.querySelector('svg'))) {
    await delay(options.animationSettleMs ?? DEFAULT_CHART_ANIMATION_SETTLE_MS);
  }

  for (const node of nodes) {
    const instance = echarts.getInstanceByDom(node);
    let svg: string | null = null;
    let source: 'rerendered' | 'keptLive' | null = null;

    if (instance) {
      try {
        svg = renderFinalFrameSvg(echarts, node, instance);
        source = 'rerendered';
      } catch (error) {
        console.warn('[DocumentShare] Could not re-render a PPTX chart, keeping the live SVG:', error);
      }
    }
    if (!svg) {
      const live = node.querySelector('svg');
      if (live) {
        svg = live.outerHTML;
        source = 'keptLive';
      }
    }
    // The snapshot only needs markup from here on; release the live chart so
    // the off-screen preview doesn't leave instances in ECharts' registry.
    if (instance && !instance.isDisposed()) instance.dispose();

    const clean = svg ? options.sanitizeSvg(svg) : null;
    if (clean && source) {
      node.innerHTML = clean;
      result[source] += 1;
    } else {
      // Drop the half-initialized ECharts wrapper rather than ship it.
      node.innerHTML = '';
      result.failed += 1;
    }
  }

  return result;
}
