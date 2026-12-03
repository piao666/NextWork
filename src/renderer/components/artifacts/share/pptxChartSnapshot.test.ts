// @vitest-environment jsdom
import * as echarts from 'echarts';
import { afterEach, describe, expect, test } from 'vitest';

import { sanitizeInlineChartSvg } from './documentShareSnapshot';
import { freezePptxCharts } from './pptxChartSnapshot';

const LINE_OPTION = {
  xAxis: { type: 'category', data: ['W1', 'W2', 'W3', 'W4'] },
  yAxis: { type: 'value' },
  series: [{ type: 'line', data: [45, 52, 38, 61] }],
};

const passThrough = (svg: string) => svg;

function createChartNode(): HTMLElement {
  const node = document.createElement('div');
  node.className = 'chart-node';
  node.style.width = '320px';
  node.style.height = '200px';
  document.body.appendChild(node);
  return node;
}

/** Mirrors pptx-preview: the chart is created in a later macrotask, animated. */
function scheduleLikePptxPreview(node: HTMLElement): void {
  setTimeout(() => {
    const chart = echarts.init(node, null, { renderer: 'svg', width: 320, height: 200 });
    chart.setOption(LINE_OPTION);
  }, 0);
}

afterEach(() => {
  document.querySelectorAll('.chart-node').forEach(node => {
    echarts.getInstanceByDom(node as HTMLElement)?.dispose();
  });
  document.body.innerHTML = '';
});

describe('freezePptxCharts', () => {
  test('waits for the deferred chart and freezes its final frame as static SVG', async () => {
    const node = createChartNode();
    scheduleLikePptxPreview(node);

    // This is the state the snapshot used to serialize: an empty chart box.
    expect(node.innerHTML).toBe('');

    const result = await freezePptxCharts(document.body, { sanitizeSvg: passThrough });

    expect(result).toEqual({ total: 1, rerendered: 1, keptLive: 0, failed: 0 });
    const svg = node.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('viewBox')).toBe('0 0 320 200');
    // The line series is drawn (axis labels alone would not contain W4's value path).
    expect(node.innerHTML).toContain('W4');
    expect(node.querySelectorAll('path').length).toBeGreaterThan(0);
    // No CSS animation left behind for the share page to replay from zero.
    expect(node.innerHTML).not.toContain('@keyframes');
    // The live instance is released once its markup is captured.
    expect(echarts.getInstanceByDom(node)).toBeUndefined();
  });

  test('produces SVG the share sanitizer accepts', async () => {
    const node = createChartNode();
    scheduleLikePptxPreview(node);

    const result = await freezePptxCharts(document.body, { sanitizeSvg: sanitizeInlineChartSvg });

    expect(result).toEqual({ total: 1, rerendered: 1, keptLive: 0, failed: 0 });
    expect(node.querySelector('svg')).not.toBeNull();
    expect(node.innerHTML).toContain('W4');
  });

  test('keeps the live SVG when no ECharts instance is reachable', async () => {
    const node = createChartNode();
    node.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>';

    const result = await freezePptxCharts(document.body, {
      sanitizeSvg: passThrough,
      animationSettleMs: 0,
    });

    expect(result).toEqual({ total: 1, rerendered: 0, keptLive: 1, failed: 0 });
    expect(node.innerHTML).toContain('M0 0L10 10');
  });

  test('empties a chart node that never renders instead of hanging', async () => {
    const node = createChartNode();

    const result = await freezePptxCharts(document.body, {
      sanitizeSvg: passThrough,
      initTimeoutMs: 50,
    });

    expect(result).toEqual({ total: 1, rerendered: 0, keptLive: 0, failed: 1 });
    expect(node.innerHTML).toBe('');
  });

  test('drops a chart whose SVG the sanitizer rejects', async () => {
    const node = createChartNode();
    scheduleLikePptxPreview(node);

    const result = await freezePptxCharts(document.body, { sanitizeSvg: () => null });

    expect(result.failed).toBe(1);
    expect(node.innerHTML).toBe('');
  });

  test('is a no-op when the slides contain no charts', async () => {
    document.body.innerHTML = '<div class="slide"><p>text only</p></div>';

    const result = await freezePptxCharts(document.body, { sanitizeSvg: passThrough });

    expect(result).toEqual({ total: 0, rerendered: 0, keptLive: 0, failed: 0 });
    expect(document.body.innerHTML).toContain('text only');
  });
});
