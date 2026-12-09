// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { CHART_HOVER_HELPERS_SOURCE, injectWidgetBaseline, WidgetChartKind } from './canvasWidgetBaseline';

const POINTER_ACTIONS = ['pointermove', 'pointerdown'] as const;
const RADAR_MARKS = `
  <polygon points="260,60 374,143 331,277 189,277 146,143" fill="none" stroke-dasharray="4 3" />
  <polygon points="260,72 340,154 316,258 218,238 180,154" fill="#5b7fe0" fill-opacity="0.25" />
  <polygon points="260,108 363,147 309,248 204,258 157,147" fill="#54a18a" fill-opacity="0.25" />
  <text x="260" y="40">易用性</text>
  <text x="385" y="145">自动化</text>
  <text x="340" y="295">协作</text>
  <text x="170" y="295">报表</text>
  <text x="110" y="145">安全</text>
  <text x="220" y="325">A 39元</text>
  <text x="310" y="325">B 59元</text>
  <g style="fill:#5b7fe0">
    <circle cx="260" cy="72" r="4" data-x="易用性" data-y="9分" data-series="A" />
    <circle cx="340" cy="154" r="4" data-x="自动化" data-y="7分" data-series="A" />
    <circle cx="316" cy="258" r="4" data-x="协作" data-y="8分" data-series="A" />
    <circle cx="218" cy="238" r="4" data-x="报表" data-y="6分" data-series="A" />
    <circle cx="180" cy="154" r="4" data-x="安全" data-y="7分" data-series="A" />
  </g>
  <g style="fill:#54a18a">
    <circle cx="260" cy="108" r="4" data-x="易用性" data-y="6分" data-series="B" />
    <circle cx="363" cy="147" r="4" data-x="自动化" data-y="9分" data-series="B" />
    <circle cx="309" cy="248" r="4" data-x="协作" data-y="7分" data-series="B" />
    <circle cx="204" cy="258" r="4" data-x="报表" data-y="8分" data-series="B" />
    <circle cx="157" cy="147" r="4" data-x="安全" data-y="9分" data-series="B" />
  </g>`;

beforeAll(() => {
  const html = injectWidgetBaseline('<html><head></head><body></body></html>');
  const script = /<script data-nextwork-widget-chart-hover>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!script) throw new Error('Chart hover script missing');
  new Function(script)();
});

beforeEach(() => {
  // jsdom has no SVG coordinate transforms; use a 1:1 screen/viewBox mapping.
  vi.stubGlobal('DOMPoint', class {
    constructor(public x: number, public y: number) {}
    matrixTransform() { return this; }
  });
});

afterEach(() => {
  window.dispatchEvent(new Event('blur'));
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mountRadar(marks = RADAR_MARKS, withPlot = true, kind: WidgetChartKind | null = WidgetChartKind.Radar): SVGSVGElement {
  document.body.innerHTML = `<svg ${kind ? `data-chart="${kind}"` : ''} ${withPlot ? 'data-plot="140 60 380 280"' : ''}>
    <title>两款项目工具五维对比</title>${marks}
  </svg>`;
  const svg = document.querySelector('svg')!;
  Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
  svg.querySelectorAll('circle').forEach(mark => {
    const attr = (name: string) => Number(mark.getAttribute(name));
    vi.spyOn(mark, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(attr('cx') - 4, attr('cy') - 4, 8, 8),
    );
  });
  window.dispatchEvent(new Event('DOMContentLoaded'));
  return svg;
}

const tip = () => document.querySelector<HTMLElement>('[data-nw-chart-tip]');

describe('radar tooltip-only interaction', () => {
  test('preserves the declared radar kind instead of inferring a line chart from circles', () => {
    const inferKind = new Function(`${CHART_HOVER_HELPERS_SOURCE};return nwInferKind;`)();
    expect(inferKind(` ${WidgetChartKind.Radar.toUpperCase()} `, [{ tag: 'circle' }, { tag: 'circle' }]))
      .toBe(WidgetChartKind.Radar);
  });

  test.each(POINTER_ACTIONS)('%s shows dimension scores only in the tooltip, without changing the chart', action => {
    const svg = mountRadar();
    const original = svg.outerHTML;
    svg.dispatchEvent(new MouseEvent(action, { clientX: 363, clientY: 147 }));

    expect(svg.getAttribute('data-chart')).toBe(WidgetChartKind.Radar);
    expect(tip()?.style.display).toBe('block');
    expect(tip()?.textContent).toBe('自动化A: 7分B: 9分');
    expect(svg.querySelector('[data-nw-overlay]')).toBeNull();
    expect(svg.outerHTML).toBe(original);
    expect(svg.querySelector('title')).toBeNull();
    expect(svg.getAttribute('aria-label')).toBe('两款项目工具五维对比');
  });

  test.each(POINTER_ACTIONS)('%s recognizes older radar widgets without data-chart and keeps grid lines intact', action => {
    const svg = mountRadar(RADAR_MARKS, false, null);
    const original = svg.outerHTML;
    svg.dispatchEvent(new MouseEvent(action, { clientX: 363, clientY: 147 }));

    expect(svg.getAttribute('data-chart')).toBe(WidgetChartKind.Radar);
    expect(tip()?.textContent).toBe('自动化A: 7分B: 9分');
    expect(svg.querySelector('[data-nw-overlay]')).toBeNull();
    expect(svg.querySelector('polygon')?.getAttribute('stroke-dasharray')).toBe('4 3');
    expect(svg.outerHTML).toBe(original);
  });

  test('does not infer radar from unrelated grid polygons and line-chart points', () => {
    const marks = RADAR_MARKS.replace(/<polygon[^>]+fill="#[^>]+>/g, '');
    const svg = mountRadar(marks, true, null);
    svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 340, clientY: 154 }));

    expect(svg.getAttribute('data-chart')).toBe(WidgetChartKind.Line);
    expect(svg.querySelector('[data-nw-overlay] line')).not.toBeNull();
  });

  test('a radar mislabeled as line keeps tooltip-only hover instead of drawing guides', () => {
    const svg = mountRadar(RADAR_MARKS, true, WidgetChartKind.Line);
    svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 340, clientY: 154 }));

    expect(svg.getAttribute('data-chart')).toBe(WidgetChartKind.Radar);
    expect(tip()?.textContent).toBe('自动化A: 7分B: 9分');
    expect(svg.querySelector('[data-nw-overlay]')).toBeNull();
  });

  test('an explicit line chart without radar polygons still draws guides', () => {
    const svg = mountRadar(`
      <circle cx="200" cy="120" r="4" style="fill:#5b7fe0" data-x="12/01" data-y="9分" />
      <circle cx="300" cy="180" r="4" style="fill:#5b7fe0" data-x="12/02" data-y="7分" />
      <circle cx="390" cy="150" r="4" style="fill:#5b7fe0" data-x="12/03" data-y="8分" />`,
    true, WidgetChartKind.Line);
    svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 300, clientY: 180 }));

    expect(svg.getAttribute('data-chart')).toBe(WidgetChartKind.Line);
    expect(svg.querySelector('[data-nw-overlay] line')).not.toBeNull();
  });

  test.each(POINTER_ACTIONS)('%s tolerates rounded polygon vertices off the data points', action => {
    // 出图模型常把顶点与数据点分别四舍五入，差 1–3px 仍是同一张雷达图。
    const jittered = RADAR_MARKS.replace('260,72 340,154', '263,74 337,152');
    const svg = mountRadar(jittered, true, null);
    svg.dispatchEvent(new MouseEvent(action, { clientX: 340, clientY: 154 }));

    expect(svg.getAttribute('data-chart')).toBe(WidgetChartKind.Radar);
    expect(svg.querySelector('[data-nw-overlay]')).toBeNull();
  });

  test('does not mistake a line chart area polygon drawn through its points for radar', () => {
    // 折线图的面积多边形顶点也落在数据点上，但沿一个方向铺开，不是绕中心分布。
    const svg = mountRadar(`
      <polygon points="200,120 300,180 390,150" fill="#5b7fe0" fill-opacity="0.2" />
      <circle cx="200" cy="120" r="4" style="fill:#5b7fe0" data-x="12/01" data-y="9分" />
      <circle cx="300" cy="180" r="4" style="fill:#5b7fe0" data-x="12/02" data-y="7分" />
      <circle cx="390" cy="150" r="4" style="fill:#5b7fe0" data-x="12/03" data-y="8分" />`,
    true, null);
    svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 300, clientY: 180 }));

    expect(svg.getAttribute('data-chart')).toBe(WidgetChartKind.Line);
    expect(svg.querySelector('[data-nw-overlay] line')).not.toBeNull();
  });

  test('switches dimensions in two dimensions and keeps all series together', () => {
    const svg = mountRadar(`
      <circle cx="260" cy="80" r="4" data-x="易用性" data-y="9分" data-series="A" />
      <circle cx="260" cy="110" r="4" data-x="易用性" data-y="6分" data-series="B" />
      <circle cx="260" cy="260" r="4" data-x="协作" data-y="8分" data-series="A" />
      <circle cx="260" cy="230" r="4" data-x="协作" data-y="7分" data-series="B" />`);
    svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 260, clientY: 80 }));
    expect(tip()?.textContent).toBe('易用性A: 9分B: 6分');
    svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 260, clientY: 230 }));
    expect(tip()?.textContent).toBe('协作A: 8分B: 7分');
    expect(svg.querySelector('[data-nw-overlay]')).toBeNull();
  });

  test('works without data-plot and follows the pointer within the same dimension', () => {
    const svg = mountRadar(RADAR_MARKS, false);
    svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 340, clientY: 154 }));
    const left = tip()?.style.left;
    svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 363, clientY: 147 }));
    expect(tip()?.textContent).toBe('自动化A: 7分B: 9分');
    expect(tip()?.style.left).not.toBe(left);
  });

  const dismissals = {
    leave: (svg: SVGSVGElement) => svg.dispatchEvent(new MouseEvent('pointerleave')),
    outsidePlot: (svg: SVGSVGElement) => svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 20, clientY: 20 })),
    blur: () => window.dispatchEvent(new Event('blur')),
    snapshot: () => window.dispatchEvent(new MessageEvent('message', { data: { type: 'openclaw:widget-snapshot-request' } })),
  };
  test.each(Object.entries(dismissals))('%s hides the tooltip and allows selecting again', (_name, dismiss) => {
    const svg = mountRadar();
    const original = svg.outerHTML;
    svg.dispatchEvent(new MouseEvent('pointerdown', { clientX: 363, clientY: 147 }));
    dismiss(svg);
    expect(tip()?.style.display).toBe('none');
    expect(svg.outerHTML).toBe(original);
    svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 363, clientY: 147 }));
    expect(tip()?.style.display).toBe('block');
  });
});
