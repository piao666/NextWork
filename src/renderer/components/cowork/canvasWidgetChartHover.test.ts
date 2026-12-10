// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { injectWidgetBaseline } from './canvasWidgetBaseline';

const POINTER_ACTIONS = ['pointermove', 'pointerdown'] as const;

beforeAll(() => {
  const html = injectWidgetBaseline('<html><head></head><body></body></html>');
  const script = /<script data-nextwork-widget-chart-hover>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!script) throw new Error('Chart hover script missing');
  new Function(script)();
});

beforeEach(() => {
  // jsdom has no SVG coordinate transforms; fixtures use a 1:1 screen/viewBox mapping.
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

function mountChart(kind: string, marks: string): SVGSVGElement {
  document.body.innerHTML = `<svg data-chart="${kind}" data-plot="60 40 460 300">
    <line x1="60" y1="40" x2="60" y2="300" />
    <line x1="460" y1="40" x2="460" y2="300" />
    <text x="60" y="325">2026-12-01</text>
    <text x="40" y="300">0</text>
    <text x="30" y="30">mmol/L</text>
    ${marks}
  </svg>`;
  const svg = document.querySelector('svg')!;
  Object.defineProperty(svg, 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) });
  svg.querySelectorAll('[data-x][data-y]').forEach(mark => {
    const attr = (name: string) => Number(mark.getAttribute(name));
    const box = mark.tagName.toLowerCase() === 'circle'
      ? new DOMRect(attr('cx') - attr('r'), attr('cy') - attr('r'), 2 * attr('r'), 2 * attr('r'))
      : new DOMRect(attr('x'), attr('y'), attr('width'), attr('height'));
    vi.spyOn(mark, 'getBoundingClientRect').mockReturnValue(box);
  });
  window.dispatchEvent(new Event('DOMContentLoaded'));
  return svg;
}

function expectOnlyGuides(svg: SVGSVGElement, count: number): Element[] {
  const overlays = svg.querySelectorAll('g[data-nw-overlay]');
  expect(overlays).toHaveLength(1);
  const children = [...overlays[0].children];
  expect(children).toHaveLength(count);
  for (const child of children) {
    expect(child.tagName.toLowerCase()).toBe('line');
    expect(child.getAttribute('stroke-dasharray')).toBe('4 3');
  }
  return children;
}

const LINE_MARKS = `
  <circle cx="160" cy="100" r="4" style="fill:#c00" data-x="12/01" data-y="9.4 mmol/L" data-series="A" />
  <circle cx="160" cy="180" r="4" style="fill:#00c" data-x="12/01" data-y="7.3 mmol/L" data-series="B" data-axis="right" />
  <circle cx="320" cy="120" r="4" data-x="12/02" data-y="8.8 mmol/L" data-series="A" />`;

describe('chart axis hover DOM', () => {
  test.each(POINTER_ACTIONS)('%s: dual-axis line chart keeps guides and tooltip, not axis badges', action => {
    const svg = mountChart('line', LINE_MARKS);
    const axisText = [...svg.querySelectorAll('text')].map(text => text.outerHTML);
    svg.dispatchEvent(new MouseEvent(action, { clientX: 160, clientY: 140 }));

    const lines = expectOnlyGuides(svg, 3);
    expect(lines.map(line => ['x1', 'y1', 'x2', 'y2'].map(attr => line.getAttribute(attr))))
      .toEqual([
        ['160', '40', '160', '300'],
        ['60', '100', '160', '100'],
        ['460', '180', '160', '180'],
      ]);
    expect([...svg.querySelectorAll('text')].map(text => text.outerHTML)).toEqual(axisText);
    expect(svg.querySelector('circle')?.getAttribute('r')).toBe('6');
    const tip = document.querySelector<HTMLElement>('[data-nw-chart-tip]')!;
    expect(tip.style.display).toBe('block');
    expect(tip.textContent).toBe('12/01A: 9.4 mmol/LB: 7.3 mmol/L');
  });

  test('moving categories replaces guides; leaving restores points and hides the tooltip', () => {
    const svg = mountChart('line', LINE_MARKS);
    svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 160, clientY: 140 }));
    svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 320, clientY: 140 }));
    expectOnlyGuides(svg, 2);
    expect(svg.querySelector('circle')?.getAttribute('r')).toBe('4');
    expect(document.querySelector('[data-nw-chart-tip]')?.textContent).toBe('12/02A: 8.8 mmol/L');

    svg.dispatchEvent(new MouseEvent('pointerleave'));
    expect(svg.querySelector('[data-nw-overlay]')).toBeNull();
    expect([...svg.querySelectorAll('circle')].map(point => point.getAttribute('r'))).toEqual(['4', '4', '4']);
    expect(document.querySelector<HTMLElement>('[data-nw-chart-tip]')?.style.display).toBe('none');
  });

  test.each(POINTER_ACTIONS)('%s: vertical bars retain both projection guides without badges', action => {
    const svg = mountChart('bar', `
      <rect x="140" y="100" width="40" height="200" data-x="A" data-y="20 kg" />
      <rect x="300" y="150" width="40" height="150" data-x="B" data-y="15 kg" />`);
    svg.dispatchEvent(new MouseEvent(action, { clientX: 160, clientY: 140 }));
    expectOnlyGuides(svg, 2);
    expect(document.querySelector('[data-nw-chart-tip]')?.textContent).toBe('A20 kg');
    // The original axis text and the in-plot selection band are not axis badges.
    expect(svg.querySelectorAll('text')).toHaveLength(3);
    expect(svg.querySelectorAll('rect[data-nw-overlay]')).toHaveLength(1);
  });

  test.each(POINTER_ACTIONS)('%s: hovering an ordinary bar preserves every bar’s color hierarchy', action => {
    const svg = mountChart('bar', `
      <rect x="140" y="100" width="40" height="200" style="fill:var(--viz-blue-500)" data-x="Maximum" data-y="156" />
      <rect x="300" y="150" width="40" height="150" style="fill:var(--viz-blue-100);opacity:0.9" data-x="Ordinary" data-y="110" />`);
    const bars = [...svg.querySelectorAll<SVGRectElement>('rect[data-y]')];
    const originalStyles = bars.map(bar => bar.getAttribute('style'));

    // Moving between the maximum and an ordinary bar must not wash out either one.
    for (const clientX of [320, 160, 320]) {
      svg.dispatchEvent(new MouseEvent(action, { clientX, clientY: 180 }));
      expect(bars.map(bar => bar.getAttribute('style'))).toEqual(originalStyles);
      expect(svg.querySelector('[data-nw-orig-opacity]')).toBeNull();
      expectOnlyGuides(svg, 2);
    }
    expect(document.querySelector('[data-nw-chart-tip]')?.textContent).toBe('Ordinary110');
    svg.dispatchEvent(new MouseEvent('pointerleave'));
    expect(bars.map(bar => bar.getAttribute('style'))).toEqual(originalStyles);
    expect(svg.querySelector('[data-nw-overlay]')).toBeNull();
  });

  test.each(POINTER_ACTIONS)('%s: horizontal bars keep their dashed value projection', action => {
    const svg = mountChart('bar', `
      <rect x="60" y="90" width="200" height="20" data-x="A" data-y="20 kg" />
      <rect x="60" y="170" width="150" height="20" data-x="B" data-y="15 kg" />`);
    svg.dispatchEvent(new MouseEvent(action, { clientX: 160, clientY: 100 }));
    const [line] = expectOnlyGuides(svg, 1);
    expect(['x1', 'y1', 'x2', 'y2'].map(attr => line.getAttribute(attr)))
      .toEqual(['260', '100', '260', '300']);
    expect(document.querySelector('[data-nw-chart-tip]')?.textContent).toBe('A20 kg');
    expect(svg.querySelectorAll('text')).toHaveLength(3);
  });
});
