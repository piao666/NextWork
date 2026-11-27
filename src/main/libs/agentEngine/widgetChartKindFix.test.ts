import { describe, expect, test } from 'vitest';

import { fixWidgetBarScale } from './widgetBarScaleFix';
import { fixWidgetChartKind, inferWidgetChartKind } from './widgetChartKindFix';

const rootOf = (code: string): string => /<svg\b[^>]*>/i.exec(code)?.[0] ?? '';

/**
 * 2026-11-25 诊断包 7cbfcb81「各星期数据柱状图」：5 系列 × 7 天分组柱，柱上 data-x / data-y /
 * data-series 都写了，根上漏写 data-chart → 宿主悬浮脚本整图跳过，鼠标移上去没有高亮和准线。
 */
const GROUPED_BARS = [
  '<svg width="100%" viewBox="0 0 680 400" role="img" aria-label="各星期数据柱状图" style="max-width:680px;display:block;margin:0 auto">',
  '<rect x="70" y="250" width="12" height="50" fill="var(--accent-fill)" data-x="星期一" data-y="10" data-series="A"/>',
  '<rect x="84" y="230" width="12" height="70" fill="var(--ok)" data-x="星期一" data-y="14" data-series="B"/>',
  '<rect x="150" y="150" width="12" height="150" fill="var(--accent-fill)" data-x="星期二" data-y="30" data-series="A"/>',
  '<rect x="164" y="105" width="12" height="195" fill="var(--ok)" data-x="星期二" data-y="39" data-series="B"/>',
  '</svg>',
].join('');

const LINE = [
  '<svg viewBox="0 0 680 360" role="img">',
  '<path d="M100 200 L200 150 L300 180" fill="none" stroke="var(--accent)"/>',
  '<circle cx="100" cy="200" r="3" data-x="1月" data-y="10"/>',
  '<circle cx="200" cy="150" r="3" data-x="2月" data-y="20"/>',
  '<circle cx="300" cy="180" r="3" data-x="3月" data-y="14"/>',
  '</svg>',
].join('');

const PIE = [
  '<svg viewBox="0 0 680 400">',
  '<circle cx="340" cy="180" r="110" fill="none" stroke-width="36" stroke-dasharray="136.1 691.2" data-x="A" data-y="20件"/>',
  '<circle cx="340" cy="180" r="110" fill="none" stroke-width="36" stroke-dasharray="205.4 691.2" stroke-dashoffset="-138.1" data-x="B" data-y="30件"/>',
  '</svg>',
].join('');

describe('inferWidgetChartKind', () => {
  test('按数据元素推断图型', () => {
    expect(inferWidgetChartKind(GROUPED_BARS)).toBe('bar');
    expect(inferWidgetChartKind(LINE)).toBe('line');
    expect(inferWidgetChartKind(PIE)).toBe('pie');
    expect(inferWidgetChartKind('<svg><path d="M0 0" data-x="A" data-y="1" data-pct="50%"/></svg>')).toBe('pie');
  });

  test('柱线组合图按 bar（悬浮按列高亮）', () => {
    const combo = GROUPED_BARS.replace('</svg>', '<circle cx="76" cy="200" r="3" data-x="星期一" data-y="5" data-series="C"/></svg>');
    expect(inferWidgetChartKind(combo)).toBe('bar');
  });

  test('认不准的不推断：没有数据元素 / 散点（没有线串起点）', () => {
    expect(inferWidgetChartKind('<svg viewBox="0 0 10 10"><rect x="0" y="0" width="5" height="5"/></svg>')).toBeNull();
    const scatter = LINE.replace(/<path[^>]*>/, '');
    expect(inferWidgetChartKind(scatter)).toBeNull();
  });
});

describe('fixWidgetChartKind', () => {
  test('现场：分组柱状图根上补 data-chart="bar"，其余不动', () => {
    const { code, fixed } = fixWidgetChartKind(GROUPED_BARS);
    expect(fixed).toBe(1);
    expect(rootOf(code)).toBe('<svg data-chart="bar" width="100%" viewBox="0 0 680 400" role="img" aria-label="各星期数据柱状图" style="max-width:680px;display:block;margin:0 auto">');
    expect(code.slice(rootOf(code).length)).toBe(GROUPED_BARS.slice(rootOf(GROUPED_BARS).length));
  });

  test('折线 / 饼图同样补上', () => {
    expect(rootOf(fixWidgetChartKind(LINE).code)).toContain('data-chart="line"');
    expect(rootOf(fixWidgetChartKind(PIE).code)).toContain('data-chart="pie"');
  });

  test('已写了宿主认识的图型原样返回（不覆盖模型的判断）', () => {
    const declared = GROUPED_BARS.replace('<svg ', '<svg data-chart="line" ');
    expect(fixWidgetChartKind(declared)).toEqual({ code: declared, fixed: 0 });
  });

  test('写了宿主不认的值时改成推断值', () => {
    const odd = GROUPED_BARS.replace('<svg ', '<svg data-chart="grouped-bar" ');
    const { code, fixed } = fixWidgetChartKind(odd);
    expect(fixed).toBe(1);
    expect(rootOf(code)).toContain('data-chart="bar"');
    expect(rootOf(code)).not.toContain('grouped-bar');
  });

  test('流程图等非数据图不动', () => {
    const flow = '<svg viewBox="0 0 400 200"><rect x="10" y="10" width="100" height="40"/><text x="60" y="30">开始</text></svg>';
    expect(fixWidgetChartKind(flow)).toEqual({ code: flow, fixed: 0 });
  });

  test('补上之后柱高比例尺修正随之生效（原先因为没有 data-chart 直接跳过）', () => {
    const svg = [
      '<svg width="100%" viewBox="0 0 680 380" role="img" data-plot="60 40 640 320">',
      '<line x1="60" y1="40" x2="60" y2="320"/>',
      '<line x1="60" y1="320" x2="640" y2="320"/>',
      ...[['3.5', 40], ['2.8', 110], ['2.1', 180], ['1.4', 250], ['0', 320]]
        .map(([t, y]) => `<text x="52" y="${y}" text-anchor="end" dominant-baseline="central">${t}</text>`),
      '<rect x="100" y="251.4" width="72" height="68.6" rx="4" data-x="Q1" data-y="1.2亿"/>',
      '<rect x="240" y="217.1" width="72" height="102.9" rx="4" data-x="Q2" data-y="1.8亿"/>',
      '<rect x="380" y="182.9" width="72" height="137.1" rx="4" data-x="Q3" data-y="2.4亿"/>',
      '<rect x="520" y="142.9" width="72" height="177.1" rx="4" data-x="Q4" data-y="3.1亿"/>',
      '</svg>',
    ].join('');
    expect(fixWidgetBarScale(svg).fixed).toBe(0);
    expect(fixWidgetBarScale(fixWidgetChartKind(svg).code).fixed).toBeGreaterThan(0);
  });
});
